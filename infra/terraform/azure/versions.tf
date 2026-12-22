terraform {
  # 1.11+ for write-only arguments: the database admin password never lands in the state file (RB-01, RB-26)
  required_version = ">= 1.11.0"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.81"
    }
  }

  # Remote state (separate storage account, versioned, BRS 7.3) is configured per environment
  # with `terraform init -backend-config=...` once the Azure subscription exists.
}
