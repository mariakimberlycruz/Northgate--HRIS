provider "azurerm" {
  features {}
  subscription_id = var.subscription_id
}

locals {
  # Tagging convention, BRS 7.2.
  tags = {
    app         = "northgate-hris"
    env         = var.env
    owner       = var.owner
    cost-center = var.cost_center
  }
}

resource "azurerm_resource_group" "main" {
  name     = "rg-northgate-hris-${var.env}"
  location = var.location
  tags     = local.tags
}

# Planned modules (infra/terraform/modules), added in later blocks:
# container_apps (api, worker, scheduler), postgres_flexible, redis, storage, key_vault, front_door, monitoring.
