-- Help hub in more than one language (Tagalog edition). Every topic now belongs to a language ('en' or 'tl'); a company holds its own copy of each.
-- Search uses the English dictionary for 'en' and the plain ('simple') one for 'tl' (it has no stemming, which suits Tagalog and the English
-- screen names kept in the text). The generated search column has to be rebuilt to change its expression.
ALTER TABLE help_topic ADD COLUMN lang text NOT NULL DEFAULT 'en' CHECK (lang IN ('en', 'tl'));
ALTER TABLE help_topic DROP CONSTRAINT help_topic_tenant_id_key_key;
ALTER TABLE help_topic ADD CONSTRAINT help_topic_tenant_lang_key UNIQUE (tenant_id, lang, key);
ALTER TABLE help_topic DROP COLUMN search;
ALTER TABLE help_topic ADD COLUMN search tsvector GENERATED ALWAYS AS (
  CASE WHEN lang = 'tl' THEN
    setweight(to_tsvector('simple', title), 'A') || setweight(to_tsvector('simple', article_title), 'B') || setweight(to_tsvector('simple', body_text), 'C')
  ELSE
    setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', article_title), 'B') || setweight(to_tsvector('english', body_text), 'C')
  END) STORED;
CREATE INDEX help_topic_search_idx ON help_topic USING gin (search);
DROP INDEX help_topic_sort_idx;
CREATE INDEX help_topic_sort_idx ON help_topic (tenant_id, lang, sort);
