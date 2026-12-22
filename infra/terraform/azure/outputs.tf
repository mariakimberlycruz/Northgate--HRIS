output "front_door_endpoint" {
  description = "Point the public host name's CNAME here, and add the TXT validation record shown in the portal."
  value       = azurerm_cdn_frontdoor_endpoint.main.host_name
}

output "nat_outbound_ip" {
  description = "The fixed outbound address to give to SMTP providers, banks and client allowlists."
  value       = azurerm_public_ip.nat.ip_address
}

output "key_vault_name" {
  description = "Where the operator puts the secret values (see README)."
  value       = azurerm_key_vault.main.name
}

output "postgres_host" {
  description = "Private host name of the database (resolves only inside the network)."
  value       = azurerm_postgresql_flexible_server.main.fqdn
}

output "registry" {
  description = "Push the app, web and ClamAV images here and deploy them by digest."
  value       = azurerm_container_registry.main.login_server
}
