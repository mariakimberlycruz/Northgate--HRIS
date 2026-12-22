# RB-30: subscription baseline. Defender plans for what the HRIS uses (cost estimate item 13), and admin access that is just-in-time.

resource "azurerm_security_center_subscription_pricing" "plan" {
  for_each      = toset(["OpenSourceRelationalDatabases", "StorageAccounts", "KeyVaults", "Containers", "Arm"])
  tier          = "Standard"
  resource_type = each.value
}

# Northgate admins are ELIGIBLE for Contributor on the HRIS resource group through PIM (activate with a reason, time-limited);
# nobody holds it permanently. Needs Entra ID P2 for those admins (cost estimate item 17).
data "azurerm_role_definition" "contributor" {
  name = "Contributor"
}

resource "azurerm_pim_eligible_role_assignment" "admins" {
  scope              = azurerm_resource_group.main.id
  role_definition_id = "${data.azurerm_subscription.current.id}${data.azurerm_role_definition.contributor.id}"
  principal_id       = var.admin_group_object_id
  justification      = "Northgate HRIS operations: just-in-time admin access (RB-30)."
}

# The backup resource group: admins can read it, but changing it takes the same PIM step, and the WORM policy still applies.
data "azurerm_role_definition" "reader" {
  name = "Reader"
}

resource "azurerm_role_assignment" "admins_backup_read" {
  scope              = azurerm_resource_group.backup.id
  role_definition_id = "${data.azurerm_subscription.current.id}${data.azurerm_role_definition.reader.id}"
  principal_id       = var.admin_group_object_id
}

resource "azurerm_management_lock" "backup_rg" {
  name       = "no-delete-backup-rg"
  scope      = azurerm_resource_group.backup.id
  lock_level = "CanNotDelete"
  notes      = "Immutable backup copy of Northgate HRIS (RB-14)."
}
