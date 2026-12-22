# Front Door Premium + WAF (RB-06, RB-27, cost estimate item 7): TLS at the edge (TLS 1.2 minimum, managed certificate), HTTP redirected
# to HTTPS, Microsoft managed rules (DRS 2.1) and bot protection, a rate limit on sign-in and a country filter. The origins are the
# internal Container Apps, reached over Private Link; the private endpoint connection must be approved once on the environment
# (see infra/terraform/README.md).

resource "azurerm_cdn_frontdoor_profile" "main" {
  name                     = "afd-${local.n}"
  resource_group_name      = azurerm_resource_group.main.name
  sku_name                 = "Premium_AzureFrontDoor"
  response_timeout_seconds = 120
  tags                     = local.tags
}

resource "azurerm_cdn_frontdoor_endpoint" "main" {
  name                     = "ep-${local.n}"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.main.id
  tags                     = local.tags
}

resource "azurerm_cdn_frontdoor_custom_domain" "main" {
  name                     = replace(var.public_host_name, ".", "-")
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.main.id
  host_name                = var.public_host_name
  tls {
    certificate_type = "ManagedCertificate"
  }
}

locals {
  origins = {
    api = { fqdn = azurerm_container_app.role["api"].ingress[0].fqdn, probe = "/health" }
    web = { fqdn = azurerm_container_app.web.ingress[0].fqdn, probe = "/" }
  }
}

resource "azurerm_cdn_frontdoor_origin_group" "o" {
  for_each                 = local.origins
  name                     = "og-${each.key}"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.main.id
  session_affinity_enabled = false

  load_balancing {
    sample_size                 = 4
    successful_samples_required = 3
  }

  health_probe {
    interval_in_seconds = 60
    path                = each.value.probe
    protocol            = "Https"
    request_type        = "GET"
  }
}

resource "azurerm_cdn_frontdoor_origin" "o" {
  for_each                       = local.origins
  name                           = "origin-${each.key}"
  cdn_frontdoor_origin_group_id  = azurerm_cdn_frontdoor_origin_group.o[each.key].id
  host_name                      = each.value.fqdn
  origin_host_header             = each.value.fqdn
  certificate_name_check_enabled = true
  enabled                        = true

  private_link {
    request_message        = "Front Door to Northgate HRIS (${each.key})"
    target_type            = "managedEnvironments"
    location               = var.location
    private_link_target_id = azurerm_container_app_environment.main.id
  }
}

# /v1/* goes to the API, everything else to the web app. HTTPS only; plain HTTP is redirected.
resource "azurerm_cdn_frontdoor_route" "api" {
  name                            = "route-api"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.main.id
  cdn_frontdoor_origin_group_id   = azurerm_cdn_frontdoor_origin_group.o["api"].id
  cdn_frontdoor_origin_ids        = [azurerm_cdn_frontdoor_origin.o["api"].id]
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.main.id]
  patterns_to_match               = ["/v1/*", "/health"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  forwarding_protocol             = "HttpsOnly"
  link_to_default_domain          = false
}

resource "azurerm_cdn_frontdoor_route" "web" {
  name                            = "route-web"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.main.id
  cdn_frontdoor_origin_group_id   = azurerm_cdn_frontdoor_origin_group.o["web"].id
  cdn_frontdoor_origin_ids        = [azurerm_cdn_frontdoor_origin.o["web"].id]
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.main.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  forwarding_protocol             = "HttpsOnly"
  link_to_default_domain          = false
}

# Biometric clocks that cannot do HTTPS (D317): only /iclock/*, only when switched on.
resource "azurerm_cdn_frontdoor_route" "iclock" {
  count                           = var.iclock_http_enabled ? 1 : 0
  name                            = "route-iclock"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.main.id
  cdn_frontdoor_origin_group_id   = azurerm_cdn_frontdoor_origin_group.o["api"].id
  cdn_frontdoor_origin_ids        = [azurerm_cdn_frontdoor_origin.o["api"].id]
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.main.id]
  patterns_to_match               = ["/iclock/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = false
  forwarding_protocol             = "HttpsOnly"
  link_to_default_domain          = false
}

resource "azurerm_cdn_frontdoor_custom_domain_association" "main" {
  cdn_frontdoor_custom_domain_id = azurerm_cdn_frontdoor_custom_domain.main.id
  cdn_frontdoor_route_ids = concat(
    [azurerm_cdn_frontdoor_route.api.id, azurerm_cdn_frontdoor_route.web.id],
    azurerm_cdn_frontdoor_route.iclock[*].id,
  )
}

resource "azurerm_cdn_frontdoor_firewall_policy" "main" {
  name                              = "waf${replace(local.n, "-", "")}"
  resource_group_name               = azurerm_resource_group.main.name
  sku_name                          = "Premium_AzureFrontDoor"
  enabled                           = true
  mode                              = var.waf_mode
  request_body_check_enabled        = true
  custom_block_response_status_code = 403
  tags                              = local.tags

  custom_rule {
    name     = "CountryFilter"
    enabled  = true
    priority = 10
    type     = "MatchRule"
    action   = "Block"
    match_condition {
      match_variable     = "RemoteAddr"
      operator           = "GeoMatch"
      negation_condition = true
      match_values       = var.allowed_countries
    }
  }

  custom_rule {
    name                           = "SignInRateLimit"
    enabled                        = true
    priority                       = 20
    type                           = "RateLimitRule"
    action                         = "Block"
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.auth_rate_limit_per_minute
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/v1/auth/", "/v1/oauth/"]
      transforms     = ["Lowercase"]
    }
  }

  managed_rule {
    type    = "Microsoft_DefaultRuleSet"
    version = "2.1"
    action  = "Block"
  }

  managed_rule {
    type    = "Microsoft_BotManagerRuleSet"
    version = "1.1"
    action  = "Block"
  }
}

resource "azurerm_cdn_frontdoor_security_policy" "main" {
  name                     = "sp-${local.n}"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.main.id

  security_policies {
    firewall {
      cdn_frontdoor_firewall_policy_id = azurerm_cdn_frontdoor_firewall_policy.main.id
      association {
        domain {
          cdn_frontdoor_domain_id = azurerm_cdn_frontdoor_custom_domain.main.id
        }
        domain {
          cdn_frontdoor_domain_id = azurerm_cdn_frontdoor_endpoint.main.id
        }
        patterns_to_match = ["/*"]
      }
    }
  }
}
