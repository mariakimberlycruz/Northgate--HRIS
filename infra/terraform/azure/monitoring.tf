# RB-15 / RB-18 / RB-30: one log workspace; every data store and the edge send their logs to it; alerts go to the on-call address.

resource "azurerm_log_analytics_workspace" "main" {
  name                = "log-${local.n}"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
  sku                 = "PerGB2018"
  retention_in_days   = 90
  tags                = local.tags
}

resource "azurerm_monitor_diagnostic_setting" "d" {
  for_each = {
    kv        = azurerm_key_vault.main.id
    postgres  = azurerm_postgresql_flexible_server.main.id
    frontdoor = azurerm_cdn_frontdoor_profile.main.id
    files     = "${azurerm_storage_account.files.id}/blobServices/default"
    backup    = "${azurerm_storage_account.backup.id}/blobServices/default"
  }
  name                       = "to-log-analytics"
  target_resource_id         = each.value
  log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id

  enabled_log {
    category_group = "allLogs"
  }
  enabled_metric {
    category = "AllMetrics"
  }
}

# Who did what in the subscription (role changes, lock removals, deletes): kept with the rest (RB-30).
resource "azurerm_monitor_diagnostic_setting" "activity" {
  name                       = "activity-to-log-analytics"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id
  enabled_log {
    category = "Administrative"
  }
  enabled_log {
    category = "Security"
  }
  enabled_log {
    category = "Policy"
  }
}

resource "azurerm_monitor_action_group" "oncall" {
  name                = "ag-${local.n}-oncall"
  resource_group_name = azurerm_resource_group.main.name
  short_name          = "nghris"
  tags                = local.tags
  email_receiver {
    name                    = "oncall"
    email_address           = var.alert_email
    use_common_alert_schema = true
  }
}

resource "azurerm_monitor_metric_alert" "pg_cpu" {
  name                = "alert-${local.n}-pg-cpu"
  resource_group_name = azurerm_resource_group.main.name
  scopes              = [azurerm_postgresql_flexible_server.main.id]
  description         = "Database CPU above 80% for 15 minutes."
  severity            = 2
  frequency           = "PT5M"
  window_size         = "PT15M"
  tags                = local.tags
  criteria {
    metric_namespace = "Microsoft.DBforPostgreSQL/flexibleServers"
    metric_name      = "cpu_percent"
    aggregation      = "Average"
    operator         = "GreaterThan"
    threshold        = 80
  }
  action {
    action_group_id = azurerm_monitor_action_group.oncall.id
  }
}

resource "azurerm_monitor_metric_alert" "pg_storage" {
  name                = "alert-${local.n}-pg-storage"
  resource_group_name = azurerm_resource_group.main.name
  scopes              = [azurerm_postgresql_flexible_server.main.id]
  description         = "Database storage above 85%."
  severity            = 2
  frequency           = "PT15M"
  window_size         = "PT30M"
  tags                = local.tags
  criteria {
    metric_namespace = "Microsoft.DBforPostgreSQL/flexibleServers"
    metric_name      = "storage_percent"
    aggregation      = "Maximum"
    operator         = "GreaterThan"
    threshold        = 85
  }
  action {
    action_group_id = azurerm_monitor_action_group.oncall.id
  }
}

# Someone lifted a delete lock or changed a role assignment: always worth a look (RB-30).
resource "azurerm_monitor_activity_log_alert" "guard" {
  for_each = {
    lock-deleted  = "Microsoft.Authorization/locks/delete"
    role-assigned = "Microsoft.Authorization/roleAssignments/write"
  }
  name                = "alert-${local.n}-${each.key}"
  resource_group_name = azurerm_resource_group.main.name
  location            = "global"
  scopes              = [data.azurerm_subscription.current.id]
  description         = "Activity: ${each.value}"
  tags                = local.tags
  criteria {
    category       = "Administrative"
    operation_name = each.value
  }
  action {
    action_group_id = azurerm_monitor_action_group.oncall.id
  }
}
