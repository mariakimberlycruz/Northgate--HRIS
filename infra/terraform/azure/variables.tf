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
