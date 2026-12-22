provider "aws" {
  region = var.region
  default_tags {
    # Tagging convention, BRS 7.2.
    tags = {
      app         = "northgate-hris"
      env         = var.env
      owner       = var.owner
      cost-center = var.cost_center
    }
  }
}

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  n          = "northgate-hris-${var.env}"
  account_id = data.aws_caller_identity.current.account_id
  azs        = slice(data.aws_availability_zones.available.names, 0, 2)
}
