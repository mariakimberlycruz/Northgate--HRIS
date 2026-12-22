# ---- Key Vault (RB-01, RB-30) -------------------------------------------------------------------------------------------------
# Premium (HSM-backed keys), RBAC only (no access policies), purge protection, private endpoint only. Terraform never writes secret
# VALUES (they would sit in the state file): the operator puts them in with az keyvault secret set, see infra/terraform/README.md.

resource "azurerm_key_vault" "main" {
  name                          = "kv-${local.flat}"
  location                      = var.location
  resource_group_name           = azurerm_resource_group.main.name
  tenant_id                     = var.tenant_id
  sku_name                      = "premium"
  rbac_authorization_enabled    = true
  purge_protection_enabled      = true
  soft_delete_retention_days    = 90
  public_network_access_enabled = length(var.operator_ip_ranges) > 0
  network_acls {
    bypass         = "None"
    default_action = "Deny"
    ip_rules       = var.operator_ip_ranges
  }
  tags = local.tags
}

# The data-encryption master key the KMS adapter wraps tenant data keys with (KMS_PROVIDER=azure-key-vault).
# Expiry is set per key version by the rotation policy below (expire after 2 years, rotated 30 days before), so no fixed date here.
#trivy:ignore:AVD-AZU-0014
resource "azurerm_key_vault_key" "master" {
  name         = "northgate-master"
  key_vault_id = azurerm_key_vault.main.id
  key_type     = "RSA-HSM"
  key_size     = 3072
  key_opts     = ["wrapKey", "unwrapKey"]
  rotation_policy {
    automatic {
      time_before_expiry = "P30D"
    }
    expire_after         = "P2Y"
    notify_before_expiry = "P60D"
  }
}

# Secrets the app reads, by name. Values are set by the operator, never by Terraform (RB-01).
locals {
  app_secrets = {
    "database-url"          = "DATABASE_URL"
    "database-platform-url" = "DATABASE_PLATFORM_URL"
    "database-worker-url"   = "DATABASE_WORKER_URL"
    "database-admin-url"    = "DATABASE_ADMIN_URL"
    "redis-url"             = "REDIS_URL"
    "jwt-signing-secret"    = "JWT_SIGNING_SECRET"
    "smtp-url"              = "SMTP_URL"
    "sso-microsoft-secret"  = "SSO_MICROSOFT_CLIENT_SECRET"
    "sso-google-secret"     = "SSO_GOOGLE_CLIENT_SECRET"
  }
}

resource "azurerm_role_assignment" "app_kv_secrets" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.app.principal_id
}

resource "azurerm_role_assignment" "app_kv_crypto" {
  scope                = azurerm_key_vault_key.master.resource_versionless_id
  role_definition_name = "Key Vault Crypto User"
  principal_id         = azurerm_user_assigned_identity.app.principal_id
}

resource "azurerm_private_endpoint" "kv" {
  name                = "pe-${local.n}-kv"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
  subnet_id           = azurerm_subnet.endpoints.id
  tags                = local.tags
  private_service_connection {
    name                           = "kv"
    private_connection_resource_id = azurerm_key_vault.main.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }
  private_dns_zone_group {
    name                 = "kv"
    private_dns_zone_ids = [azurerm_private_dns_zone.z["vault"].id]
  }
}

# ---- Application files: documents, payslips (RB-02) ---------------------------------------------------------------------------

# Blob reads, writes and deletes are logged through the diagnostic setting in monitoring.tf (the classic logging this check
# looks for is retired). Encryption is Microsoft-managed plus infrastructure (double) encryption; a customer-managed key is
# a later option (Section 21) and would add a key that must never be lost.
#trivy:ignore:AVD-AZU-0057
#trivy:ignore:AVD-AZU-0060
resource "azurerm_storage_account" "files" {
  name                              = "st${local.flat}"
  location                          = var.location
  resource_group_name               = azurerm_resource_group.main.name
  account_tier                      = "Standard"
  account_replication_type          = "GRS"
  account_kind                      = "StorageV2"
  min_tls_version                   = "TLS1_2"
  https_traffic_only_enabled        = true
  allow_nested_items_to_be_public   = false
  shared_access_key_enabled         = false
  default_to_oauth_authentication   = true
  infrastructure_encryption_enabled = true
  public_network_access_enabled     = false
  network_rules {
    default_action = "Deny"
    bypass         = ["AzureServices"]
  }
  tags = local.tags

  blob_properties {
    versioning_enabled  = true
    change_feed_enabled = true
    delete_retention_policy {
      days = 90
    }
    container_delete_retention_policy {
      days = 90
    }
  }
}

resource "azurerm_storage_container" "documents" {
  name                  = "documents"
  storage_account_id    = azurerm_storage_account.files.id
  container_access_type = "private"
}

resource "azurerm_role_assignment" "app_files" {
  scope                = azurerm_storage_account.files.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.app.principal_id
}

resource "azurerm_private_endpoint" "files" {
  name                = "pe-${local.n}-files"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
  subnet_id           = azurerm_subnet.endpoints.id
  tags                = local.tags
  private_service_connection {
    name                           = "files"
    private_connection_resource_id = azurerm_storage_account.files.id
    subresource_names              = ["blob"]
    is_manual_connection           = false
  }
  private_dns_zone_group {
    name                 = "blob"
    private_dns_zone_ids = [azurerm_private_dns_zone.z["blob"].id]
  }
}

# ---- Immutable backup copy (RB-14, cost estimate item 8) ----------------------------------------------------------------------
# Version-level WORM can only be switched on when the account is created, so it is here from day one. Nightly encrypted pg_dump and
# copies of blob versions are written by the backup writer identity, which can add but (once the policy is locked) never remove.

# Blob reads, writes and deletes are logged through the diagnostic setting in monitoring.tf (the classic logging this check
# looks for is retired). Encryption is Microsoft-managed plus infrastructure (double) encryption; a customer-managed key is
# a later option (Section 21) and would add a key that must never be lost.
#trivy:ignore:AVD-AZU-0057
#trivy:ignore:AVD-AZU-0060
resource "azurerm_storage_account" "backup" {
  name                              = "stbk${local.flat}"
  location                          = var.location
  resource_group_name               = azurerm_resource_group.backup.name
  account_tier                      = "Standard"
  account_replication_type          = "GRS"
  account_kind                      = "StorageV2"
  access_tier                       = "Cool"
  min_tls_version                   = "TLS1_2"
  https_traffic_only_enabled        = true
  allow_nested_items_to_be_public   = false
  shared_access_key_enabled         = false
  default_to_oauth_authentication   = true
  infrastructure_encryption_enabled = true
  public_network_access_enabled     = false
  network_rules {
    default_action = "Deny"
    bypass         = ["AzureServices"]
  }
  tags = local.tags

  immutability_policy {
    state                         = var.backup_immutability_state
    period_since_creation_in_days = var.backup_retention_days
    allow_protected_append_writes = false
  }

  blob_properties {
    versioning_enabled = true
    delete_retention_policy {
      days = 30
    }
  }
}

resource "azurerm_storage_container" "backup" {
  name                  = "backups"
  storage_account_id    = azurerm_storage_account.backup.id
  container_access_type = "private"
}

resource "azurerm_role_assignment" "backup_writer" {
  scope                = azurerm_storage_account.backup.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.backup_writer.principal_id
}

resource "azurerm_private_endpoint" "backup" {
  name                = "pe-${local.n}-backup"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
  subnet_id           = azurerm_subnet.endpoints.id
  tags                = local.tags
  private_service_connection {
    name                           = "backup"
    private_connection_resource_id = azurerm_storage_account.backup.id
    subresource_names              = ["blob"]
    is_manual_connection           = false
  }
  private_dns_zone_group {
    name                 = "blob"
    private_dns_zone_ids = [azurerm_private_dns_zone.z["blob"].id]
  }
}

# ---- PostgreSQL 16 (RB-14, RB-31, RB-37) --------------------------------------------------------------------------------------

resource "azurerm_postgresql_flexible_server" "main" {
  name                              = "psql-${local.flat}"
  location                          = var.location
  resource_group_name               = azurerm_resource_group.main.name
  version                           = "16"
  sku_name                          = var.pg_sku
  storage_mb                        = 131072
  auto_grow_enabled                 = true
  zone                              = "1"
  delegated_subnet_id               = azurerm_subnet.db.id
  private_dns_zone_id               = azurerm_private_dns_zone.z["postgres"].id
  public_network_access_enabled     = false
  backup_retention_days             = 35   # point-in-time restore window (RPO 15 min, BRS 7.3)
  geo_redundant_backup_enabled      = true # restore in the paired region
  administrator_login               = var.pg_admin_login
  administrator_password_wo         = var.pg_admin_password
  administrator_password_wo_version = var.pg_admin_password_version
  tags                              = local.tags

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = true # the three application roles log in with passwords kept in Key Vault
    tenant_id                     = var.tenant_id
  }

  high_availability {
    mode                      = "ZoneRedundant"
    standby_availability_zone = "2"
  }

  maintenance_window {
    day_of_week  = 0
    start_hour   = 18 # 02:00 Manila time, Monday
    start_minute = 0
  }

  depends_on = [azurerm_private_dns_zone_virtual_network_link.z]
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "admins" {
  server_name         = azurerm_postgresql_flexible_server.main.name
  resource_group_name = azurerm_resource_group.main.name
  tenant_id           = var.tenant_id
  object_id           = var.admin_group_object_id
  principal_name      = var.admin_group_name
  principal_type      = "Group"
}

locals {
  pg_settings = {
    "require_secure_transport"   = "ON"      # RB-31: TLS only
    "ssl_min_protocol_version"   = "TLSv1.2" # RB-31
    "azure.extensions"           = "BTREE_GIST,PGAUDIT"
    "shared_preload_libraries"   = "pg_stat_statements,pgaudit"
    "pgaudit.log"                = "DDL,ROLE" # RB-31: schema and role changes are audited
    "pgaudit.log_relation"       = "OFF"
    "log_connections"            = "ON"
    "log_disconnections"         = "ON"
    "log_checkpoints"            = "ON"
    "log_min_duration_statement" = "2000" # RB-37: slow queries (ms) to the log
    "connection_throttle.enable" = "ON"
  }
}

resource "azurerm_postgresql_flexible_server_configuration" "s" {
  for_each  = local.pg_settings
  name      = each.key
  server_id = azurerm_postgresql_flexible_server.main.id
  value     = each.value
}

resource "azurerm_postgresql_flexible_server_database" "app" {
  name      = "northgate"
  server_id = azurerm_postgresql_flexible_server.main.id
  charset   = "UTF8"
  collation = "en_US.utf8"
}

# ---- Redis (job queues, rate-limit and idempotency counters) ------------------------------------------------------------------
# Azure Managed Redis (Azure Cache for Redis is closed to new customers). TLS only, private endpoint only. Access keys stay on because
# the app's Redis client authenticates with a password (kept in Key Vault as REDIS_URL); Entra authentication needs app support first.

resource "azurerm_managed_redis" "main" {
  name                      = "redis-${local.n}"
  location                  = var.location
  resource_group_name       = azurerm_resource_group.main.name
  sku_name                  = "Balanced_B0"
  high_availability_enabled = true
  public_network_access     = "Disabled"
  tags                      = local.tags

  default_database {
    access_keys_authentication_enabled = true
    client_protocol                    = "Encrypted"
    clustering_policy                  = "NoCluster" # BullMQ needs every key of a queue on one node
    eviction_policy                    = "NoEviction"
  }
}

resource "azurerm_private_endpoint" "redis" {
  name                = "pe-${local.n}-redis"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
  subnet_id           = azurerm_subnet.endpoints.id
  tags                = local.tags
  private_service_connection {
    name                           = "redis"
    private_connection_resource_id = azurerm_managed_redis.main.id
    subresource_names              = ["redisEnterprise"]
    is_manual_connection           = false
  }
  private_dns_zone_group {
    name                 = "redis"
    private_dns_zone_ids = [azurerm_private_dns_zone.z["redis"].id]
  }
}

# ---- Delete locks (RB-14, RB-30): nobody removes the data stores by accident; a lock must be lifted first, which is logged --------

resource "azurerm_management_lock" "data" {
  for_each = {
    postgres = azurerm_postgresql_flexible_server.main.id
    vault    = azurerm_key_vault.main.id
    files    = azurerm_storage_account.files.id
    backup   = azurerm_storage_account.backup.id
  }
  name       = "no-delete-${each.key}"
  scope      = each.value
  lock_level = "CanNotDelete"
  notes      = "Northgate HRIS data store. Lift only with a change record (RB-14)."
}
