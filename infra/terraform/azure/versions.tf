terraform {
  required_version = ">= 1.6.0"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
  }

  # Remote state (separate storage account, versioned, BRS 7.3) is configured per environment
  # with `terraform init -backend-config=...` once the Azure subscription exists.
}
