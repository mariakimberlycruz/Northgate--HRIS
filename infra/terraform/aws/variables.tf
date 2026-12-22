variable "env" {
  description = "Environment name."
  type        = string
  validation {
    condition     = contains(["dev", "stg", "prod"], var.env)
    error_message = "env must be dev, stg or prod."
  }
}

variable "owner" {
  description = "Owning team, used for the owner tag."
  type        = string
}

variable "cost_center" {
  description = "Cost center code for the cost-center tag."
  type        = string
}

variable "region" {
  description = "AWS region. Asia Pacific (Singapore) is the reference region (BRS A4)."
  type        = string
  default     = "ap-southeast-1"
}

variable "vpc_cidr" {
  description = "Address space of the private network."
  type        = string
  default     = "10.50.0.0/16"
}

# ---- names --------------------------------------------------------------------------------------------------------------------

variable "public_host_name" {
  description = "The host name people use (for example hris.northgate.ph). Becomes APP_BASE_URL and ALLOWED_HOSTS (RB-06)."
  type        = string
}

variable "origin_host_name" {
  description = "Host name of the internal load balancer's certificate (for example origin.hris.northgate.ph); CloudFront connects to it by this name over TLS."
  type        = string
}

# ---- images (by digest) -------------------------------------------------------------------------------------------------------

variable "app_image" {
  description = "The one application image (api, worker, scheduler, migrate by ROLE), by digest: <account>.dkr.ecr.<region>.amazonaws.com/northgate-hris@sha256:..."
  type        = string
}

variable "web_image" {
  description = "Image built from infra/docker/Dockerfile.web, by digest."
  type        = string
}

variable "clamav_image" {
  description = "ClamAV image, by digest."
  type        = string
}

# ---- people -------------------------------------------------------------------------------------------------------------------

variable "alert_email" {
  description = "Where alerts go (RB-15)."
  type        = string
}

# ---- database and cache -------------------------------------------------------------------------------------------------------

variable "db_instance_class" {
  description = "Database size (cost estimate: db.m7g.large Multi-AZ)."
  type        = string
  default     = "db.m7g.large"
}

variable "cache_node_type" {
  description = "Valkey node size (cost estimate: primary + replica)."
  type        = string
  default     = "cache.t4g.small"
}

variable "redis_auth_token" {
  description = "Valkey AUTH token, 16-128 printable characters. Write-only: never stored in the state. Generate: openssl rand -hex 32"
  type        = string
  sensitive   = true
  ephemeral   = true
}

variable "redis_auth_token_version" {
  description = "Raise by one to rotate the Valkey AUTH token."
  type        = number
  default     = 1
}

# ---- edge ---------------------------------------------------------------------------------------------------------------------

variable "waf_block" {
  description = "false for the first 1-2 weeks (managed rules count only, for tuning), then true (cost estimate section 5, RB-27)."
  type        = bool
  default     = false
}

variable "allowed_countries" {
  description = "Countries allowed through the WAF geo filter (ISO 3166 alpha-2)."
  type        = list(string)
  default     = ["PH", "SG"]
}

variable "auth_rate_limit_per_5min" {
  description = "Requests per 5 minutes per client address to /v1/auth/* at the edge (the API has its own, smaller limit too)."
  type        = number
  default     = 300
}

# ---- backups ------------------------------------------------------------------------------------------------------------------

variable "backup_retention_days" {
  description = "Object Lock (compliance mode) retention of the backup copy. BRS 8.5: payroll 10 years."
  type        = number
  default     = 3650
}

variable "backup_vault_lock_cooling_off_days" {
  description = "AWS Backup Vault Lock grace period; after it the lock is permanent (compliance mode)."
  type        = number
  default     = 7
}
