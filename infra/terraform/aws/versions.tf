terraform {
  # 1.11+ for write-only arguments: the Redis auth token never lands in the state file (RB-01, RB-26)
  required_version = ">= 1.11.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
  }

  # Remote state: an S3 bucket with versioning, KMS encryption and object lock, configured per environment with
  # `terraform init -backend-config=...` once the AWS account exists (BRS 7.3).
}
