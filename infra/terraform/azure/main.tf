provider "azurerm" {
  features {
    key_vault {
      # never purge on destroy: a deleted vault stays recoverable for its soft-delete period (RB-01)
      purge_soft_delete_on_destroy = false
    }
    resource_group {
      prevent_deletion_if_contains_resources = true
    }
  }
  subscription_id                 = var.subscription_id
  storage_use_azuread             = true # storage accounts have shared keys off (RB-02)
  resource_provider_registrations = "core"
}

data "azurerm_client_config" "current" {}
data "azurerm_subscription" "current" {}

locals {
  # Tagging convention, BRS 7.2.
  tags = {
    app         = "northgate-hris"
    env         = var.env
    owner       = var.owner
    cost-center = var.cost_center
  }
  n    = "northgate-hris-${var.env}"
  flat = "nghris${var.env}${var.name_suffix}"
}

resource "azurerm_resource_group" "main" {
  name     = "rg-${local.n}"
  location = var.location
  tags     = local.tags
}

# The backup copy lives in its own resource group, so the people and identities that run the application have no rights over it.
resource "azurerm_resource_group" "backup" {
  name     = "rg-${local.n}-backup"
  location = var.location
  tags     = local.tags
}

resource "azurerm_user_assigned_identity" "app" {
  name                = "id-${local.n}-app"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_user_assigned_identity" "backup_writer" {
  name                = "id-${local.n}-backup-writer"
  location            = var.location
  resource_group_name = azurerm_resource_group.backup.name
  tags                = local.tags
}
