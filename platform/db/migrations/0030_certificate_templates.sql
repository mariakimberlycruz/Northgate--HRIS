-- Certificates filled in from the company's own Word template (decision D286, owner request 2026-11-23).
--
-- A certificate type may now be 'template': HR uploads the company's certificate as a Word (.docx) file with fill-in fields such as
-- {{employee_name}} typed into it; issuing fills the fields from the person's record and keeps the filled file (encrypted, in object
-- storage, as the request's 'issued' attachment), which the employee downloads. The template itself is company data, not personal data:
-- it is kept on the type (at most 2 MB), with the fields found in it, checked against the allowed list when it is uploaded.

ALTER TABLE certificate_type DROP CONSTRAINT certificate_type_delivery_check;
ALTER TABLE certificate_type ADD CONSTRAINT certificate_type_delivery_check CHECK (delivery IN ('generated', 'uploaded', 'template'));
ALTER TABLE coe_request DROP CONSTRAINT coe_request_delivery_check;
ALTER TABLE coe_request ADD CONSTRAINT coe_request_delivery_check CHECK (delivery IN ('generated', 'uploaded', 'template'));

ALTER TABLE certificate_type ADD COLUMN template bytea CHECK (template IS NULL OR octet_length(template) <= 2097152);
ALTER TABLE certificate_type ADD COLUMN template_name text CHECK (template_name IS NULL OR length(template_name) <= 120);
ALTER TABLE certificate_type ADD COLUMN template_sha256 text;
ALTER TABLE certificate_type ADD COLUMN template_fields text[] NOT NULL DEFAULT '{}';
ALTER TABLE certificate_type ADD CONSTRAINT certificate_type_template_required CHECK (delivery <> 'template' OR template IS NOT NULL);
