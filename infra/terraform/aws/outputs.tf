output "cloudfront_domain" {
  description = "Point the public host name's CNAME (or Route 53 alias) here."
  value       = aws_cloudfront_distribution.main.domain_name
}

output "certificate_validation_records" {
  description = "DNS records to add so ACM can issue the edge and origin certificates."
  value = concat(
    [for o in aws_acm_certificate.edge.domain_validation_options : { name = o.resource_record_name, type = o.resource_record_type, value = o.resource_record_value }],
    [for o in aws_acm_certificate.origin.domain_validation_options : { name = o.resource_record_name, type = o.resource_record_type, value = o.resource_record_value }],
  )
}

output "origin_dns" {
  description = "origin_host_name must resolve to this internal load balancer name (a private Route 53 record or a CNAME)."
  value       = aws_lb.main.dns_name
}

output "nat_outbound_ip" {
  description = "The fixed outbound address to give to SMTP providers, banks and client allowlists."
  value       = aws_eip.nat.public_ip
}

output "secret_names" {
  description = "Secrets Manager entries the operator fills in (see README)."
  value       = [for s in aws_secretsmanager_secret.s : s.name]
}

output "db_endpoint" {
  description = "Private database endpoint."
  value       = aws_db_instance.main.address
}

output "db_master_secret_arn" {
  description = "The RDS-managed master password (rotated by RDS)."
  value       = aws_db_instance.main.master_user_secret[0].secret_arn
}

output "valkey_endpoint" {
  description = "Primary Valkey endpoint (TLS)."
  value       = aws_elasticache_replication_group.main.primary_endpoint_address
}

output "ecr_repositories" {
  description = "Push the images here and deploy them by digest."
  value       = { for k, r in aws_ecr_repository.r : k => r.repository_url }
}
