variable "subscription_id" {
  description = "Azure subscription to deploy into."
  type        = string
}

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

variable "location" {
  description = "Azure region. Southeast Asia (Singapore) is the reference region (BRS A4)."
  type        = string
  default     = "southeastasia"
}

# ---- names and addresses ------------------------------------------------------------------------------------------------------

variable "name_suffix" {
  description = "Short unique suffix for globally unique names (storage, Key Vault, registry, database), 3-8 lowercase letters/digits."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9]{3,8}$", var.name_suffix))
    error_message = "name_suffix must be 3-8 lowercase letters or digits."
  }
}

variable "public_host_name" {
  description = "The host name people use (for example hris.northgate.ph). Becomes APP_BASE_URL and ALLOWED_HOSTS (RB-06)."
  type        = string
}

variable "vnet_cidr" {
  description = "Address space of the private network."
  type        = string
  default     = "10.40.0.0/16"
}

# ---- images -------------------------------------------------------------------------------------------------------------------

variable "app_image" {
  description = "The one application image (api, worker, scheduler by ROLE), by digest: <registry>/northgate-hris@sha256:..."
  type        = string
}

variable "web_image" {
  description = "Image that serves apps/web/dist with the headers in docs/web-hosting.md (nginx), by digest."
  type        = string
}

variable "clamav_image" {
  description = "ClamAV image, pinned by digest."
  type        = string
}

# ---- identity and people ------------------------------------------------------------------------------------------------------

variable "tenant_id" {
  description = "Entra ID tenant that holds the admin group (RB-30)."
  type        = string
}

variable "admin_group_object_id" {
  description = "Entra ID group of Northgate admins. Gets PIM-eligible (not permanent) Contributor and is the database's Entra admin (RB-30, RB-31)."
  type        = string
}

variable "admin_group_name" {
  description = "Display name of that group (the database's Entra admin principal name)."
  type        = string
}

variable "alert_email" {
  description = "Where alerts go (RB-15)."
  type        = string
}

variable "operator_ip_ranges" {
  description = "CIDRs allowed to reach Key Vault while Terraform runs from outside the network. Empty (default) keeps it private-only."
  type        = list(string)
  default     = []
}

# ---- database -----------------------------------------------------------------------------------------------------------------

variable "pg_admin_login" {
  description = "Break-glass database administrator login (migrations use it; day-to-day access is the Entra admin group)."
  type        = string
  default     = "northgate"
}

variable "pg_admin_password" {
  description = "Break-glass administrator password. Write-only: never stored in the Terraform state. Generate: openssl rand -base64 36"
  type        = string
  sensitive   = true
  ephemeral   = true
}

variable "pg_admin_password_version" {
  description = "Raise by one to rotate the administrator password."
  type        = number
  default     = 1
}

variable "pg_sku" {
  description = "Database size (cost estimate: General Purpose D2ds_v5)."
  type        = string
  default     = "GP_Standard_D2ds_v5"
}

# ---- edge ---------------------------------------------------------------------------------------------------------------------

variable "waf_mode" {
  description = "Detection for the first 1-2 weeks of tuning, then Prevention (cost estimate section 5, RB-27)."
  type        = string
  default     = "Detection"
  validation {
    condition     = contains(["Detection", "Prevention"], var.waf_mode)
    error_message = "waf_mode must be Detection or Prevention."
  }
}

variable "allowed_countries" {
  description = "Countries allowed through the WAF geo filter (ISO 3166 alpha-2)."
  type        = list(string)
  default     = ["PH", "SG"]
}

variable "auth_rate_limit_per_minute" {
  description = "Requests per minute per client address to /v1/auth/* at the edge (the API has its own, smaller limit too)."
  type        = number
  default     = 100
}

variable "iclock_http_enabled" {
  description = "Allow plain HTTP on /iclock/* for biometric clocks that cannot do HTTPS (D317). Off unless such devices are in use."
  type        = bool
  default     = false
}

# ---- backups ------------------------------------------------------------------------------------------------------------------

variable "backup_retention_days" {
  description = "WORM retention of the backup copy. BRS 8.5: payroll 10 years."
  type        = number
  default     = 3650
}

variable "backup_immutability_state" {
  description = "Unlocked while testing; Locked in production. Once Locked it cannot be shortened or removed, not even by an owner."
  type        = string
  default     = "Unlocked"
  validation {
    condition     = contains(["Disabled", "Unlocked", "Locked"], var.backup_immutability_state)
    error_message = "backup_immutability_state must be Disabled, Unlocked or Locked."
  }
}
