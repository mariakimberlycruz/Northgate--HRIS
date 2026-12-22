# ---- Registry (RB-26) ---------------------------------------------------------------------------------------------------------
# No admin user and no anonymous pull: the apps pull with their managed identity. Images are referenced by digest (var.app_image).

resource "azurerm_container_registry" "main" {
  name                   = "cr${local.flat}"
  location               = var.location
  resource_group_name    = azurerm_resource_group.main.name
  sku                    = "Standard"
  admin_enabled          = false
  anonymous_pull_enabled = false
  tags                   = local.tags
}

resource "azurerm_role_assignment" "app_acr_pull" {
  scope                = azurerm_container_registry.main.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.app.principal_id
}

# ---- Container Apps environment (RB-13, RB-25) --------------------------------------------------------------------------------
# Internal only: no public ingress at all. Front Door reaches it over Private Link (edge.tf).

resource "azurerm_container_app_environment" "main" {
  name                               = "cae-${local.n}"
  location                           = var.location
  resource_group_name                = azurerm_resource_group.main.name
  infrastructure_subnet_id           = azurerm_subnet.apps.id
  infrastructure_resource_group_name = "rg-${local.n}-cae-infra"
  internal_load_balancer_enabled     = true
  zone_redundancy_enabled            = true
  public_network_access              = "Disabled"
  logs_destination                   = "log-analytics"
  log_analytics_workspace_id         = azurerm_log_analytics_workspace.main.id
  tags                               = local.tags

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

locals {
  base_url = "https://${var.public_host_name}"
  # Plain settings. Everything secret comes from Key Vault references below (secret_env).
  plain_env = {
    NODE_ENV              = "production"
    APP_BASE_URL          = local.base_url
    ALLOWED_HOSTS         = "${var.public_host_name},api.internal" # RB-06
    TRUST_PROXY_HOPS      = "2"                                    # Front Door, then the environment's ingress
    STORAGE_PROVIDER      = "azure"
    STORAGE_AZURE_ACCOUNT = azurerm_storage_account.files.name
    STORAGE_BUCKET        = azurerm_storage_container.documents.name
    SECRETS_PROVIDER      = "env" # values below are Key Vault references resolved by the platform
    KMS_PROVIDER          = "azure-key-vault"
    AZURE_KEY_VAULT_URL   = azurerm_key_vault.main.vault_uri
    AZURE_KEY_NAME        = azurerm_key_vault_key.master.name
    AZURE_CLIENT_ID       = azurerm_user_assigned_identity.app.client_id
    SCAN_PROVIDER         = "clamav"
    CLAMAV_HOST           = "clamav"
    CLAMAV_PORT           = "3310"
    EMAIL_PROVIDER        = "smtp"
    EMAIL_FROM            = "no-reply@${var.public_host_name}"
    SMS_PROVIDER          = "none"
    SSO_REDIRECT_URI      = "${local.base_url}/"
    SSO_APP_REDIRECT_URI  = "${local.base_url}/v1/auth/sso/app-return"
    DEVICE_PULL_ENABLED   = "false"
    CLIENT_RULE_SIGNOFF   = "false"
  }
  # Secrets that every role needs; each is a Key Vault reference resolved with the app identity (no value in Terraform or state).
  secret_env = {
    DATABASE_URL          = "database-url"
    DATABASE_PLATFORM_URL = "database-platform-url"
    DATABASE_WORKER_URL   = "database-worker-url"
    REDIS_URL             = "redis-url"
    JWT_SIGNING_SECRET    = "jwt-signing-secret"
    SMTP_URL              = "smtp-url"
  }
  roles = {
    api       = { cpu = 0.5, memory = "1Gi", min = 2, max = 4 }
    worker    = { cpu = 1, memory = "2Gi", min = 1, max = 2 }
    scheduler = { cpu = 0.25, memory = "0.5Gi", min = 1, max = 1 }
  }
}

resource "azurerm_container_app" "role" {
  for_each                     = local.roles
  name                         = "ca-${var.env}-${each.key}"
  container_app_environment_id = azurerm_container_app_environment.main.id
  resource_group_name          = azurerm_resource_group.main.name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"
  tags                         = local.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.app.id]
  }

  registry {
    server   = azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.app.id
  }

  dynamic "secret" {
    for_each = local.secret_env
    content {
      name                = secret.value
      identity            = azurerm_user_assigned_identity.app.id
      key_vault_secret_id = "${azurerm_key_vault.main.vault_uri}secrets/${secret.value}"
    }
  }

  # only the api is reachable, and only inside the environment (Front Door comes in over Private Link)
  dynamic "ingress" {
    for_each = each.key == "api" ? [1] : []
    content {
      external_enabled           = false
      target_port                = 3000
      transport                  = "http"
      allow_insecure_connections = false
      traffic_weight {
        percentage      = 100
        latest_revision = true
      }
    }
  }

  template {
    min_replicas = each.value.min
    max_replicas = each.value.max

    container {
      name   = each.key
      image  = var.app_image
      cpu    = each.value.cpu
      memory = each.value.memory

      env {
        name  = "ROLE"
        value = each.key
      }
      dynamic "env" {
        for_each = local.plain_env
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = local.secret_env
        content {
          name        = env.key
          secret_name = env.value
        }
      }

      dynamic "liveness_probe" {
        for_each = each.key == "api" ? [1] : []
        content {
          transport = "HTTP"
          port      = 3000
          path      = "/health"
        }
      }
    }
  }

  depends_on = [azurerm_role_assignment.app_kv_secrets, azurerm_role_assignment.app_acr_pull]
}

# ClamAV: internal TCP only, for the virus scan of every upload (RB-02).
resource "azurerm_container_app" "clamav" {
  name                         = "clamav"
  container_app_environment_id = azurerm_container_app_environment.main.id
  resource_group_name          = azurerm_resource_group.main.name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"
  tags                         = local.tags

  ingress {
    external_enabled = false
    target_port      = 3310
    exposed_port     = 3310
    transport        = "tcp"
    traffic_weight {
      percentage      = 100
      latest_revision = true
    }
  }

  template {
    min_replicas = 1
    max_replicas = 1
    container {
      name   = "clamav"
      image  = var.clamav_image
      cpu    = 1.5
      memory = "3Gi"
    }
  }
}

# The web app (static files with the CSP and security headers of docs/web-hosting.md).
resource "azurerm_container_app" "web" {
  name                         = "ca-${var.env}-web"
  container_app_environment_id = azurerm_container_app_environment.main.id
  resource_group_name          = azurerm_resource_group.main.name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"
  tags                         = local.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.app.id]
  }

  registry {
    server   = azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.app.id
  }

  ingress {
    external_enabled           = false
    target_port                = 8080
    transport                  = "http"
    allow_insecure_connections = false
    traffic_weight {
      percentage      = 100
      latest_revision = true
    }
  }

  template {
    min_replicas = 1
    max_replicas = 2
    container {
      name   = "web"
      image  = var.web_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }

  depends_on = [azurerm_role_assignment.app_acr_pull]
}

# Migrations run as a manual job with the owner role's connection (DATABASE_ADMIN_URL), which no long-running app holds (RB-31).
resource "azurerm_container_app_job" "migrate" {
  name                         = "caj-${var.env}-migrate"
  location                     = var.location
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  workload_profile_name        = "Consumption"
  replica_timeout_in_seconds   = 1800
  replica_retry_limit          = 0
  tags                         = local.tags

  manual_trigger_config {
    parallelism              = 1
    replica_completion_count = 1
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.app.id]
  }

  registry {
    server   = azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.app.id
  }

  dynamic "secret" {
    for_each = merge(local.secret_env, { DATABASE_ADMIN_URL = "database-admin-url" })
    content {
      name                = secret.value
      identity            = azurerm_user_assigned_identity.app.id
      key_vault_secret_id = "${azurerm_key_vault.main.vault_uri}secrets/${secret.value}"
    }
  }

  template {
    container {
      name   = "migrate"
      image  = var.app_image
      cpu    = 0.5
      memory = "1Gi"
      env {
        name  = "ROLE"
        value = "migrate"
      }
      dynamic "env" {
        for_each = local.plain_env
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = merge(local.secret_env, { DATABASE_ADMIN_URL = "database-admin-url" })
        content {
          name        = env.key
          secret_name = env.value
        }
      }
    }
  }

  depends_on = [azurerm_role_assignment.app_kv_secrets, azurerm_role_assignment.app_acr_pull]
}
