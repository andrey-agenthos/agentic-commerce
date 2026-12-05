-- F26.2: the v1 locale registry (F26 §5.1). The pl and de dashboards are targets for general availability
-- at launch, but stay `planned` (not built, not offered) until the gates of BR-F26-50/51 pass in the
-- platform console (F26.6). The pseudo-locales are alpha so catalogs are built from the first release.
-- Plural categories are the CLDR ones (Intl.PluralRules); a db test keeps them in step.
INSERT INTO "ui_locale" ("code", "english_name", "native_name", "direction", "status", "fallback_chain", "plural_categories", "ordinal_categories", "surfaces", "is_pseudo", "visibility", "sort") VALUES
  ('en', 'English', 'English', 'ltr', 'ga', '{en}', '{one,other}', '{one,two,few,other}', '{dashboard,emails,api_messages,storefront_messages,platform_console}', false, 'everyone', 0),
  ('pl', 'Polish', 'Polski', 'ltr', 'planned', '{en}', '{one,few,many,other}', '{other}', '{dashboard,emails,api_messages,storefront_messages}', false, 'internal', 10),
  ('de', 'German', 'Deutsch', 'ltr', 'planned', '{en}', '{one,other}', '{other}', '{dashboard,emails,api_messages,storefront_messages}', false, 'internal', 20),
  ('fr', 'French', 'Français', 'ltr', 'planned', '{en}', '{one,many,other}', '{one,other}', '{dashboard,emails,api_messages,storefront_messages}', false, 'internal', 30),
  ('es', 'Spanish', 'Español', 'ltr', 'planned', '{en}', '{one,many,other}', '{other}', '{dashboard,emails,api_messages,storefront_messages}', false, 'internal', 40),
  ('it', 'Italian', 'Italiano', 'ltr', 'planned', '{en}', '{one,many,other}', '{many,other}', '{dashboard,emails,api_messages,storefront_messages}', false, 'internal', 50),
  ('nl', 'Dutch', 'Nederlands', 'ltr', 'planned', '{en}', '{one,other}', '{other}', '{dashboard,emails,api_messages,storefront_messages}', false, 'internal', 60),
  ('pt-BR', 'Portuguese (Brazil)', 'Português (Brasil)', 'ltr', 'planned', '{en}', '{one,many,other}', '{other}', '{dashboard,emails,api_messages,storefront_messages}', false, 'internal', 70),
  ('ja', 'Japanese', '日本語', 'ltr', 'planned', '{en}', '{other}', '{other}', '{dashboard,emails,api_messages,storefront_messages}', false, 'internal', 80),
  ('en-XA', 'English (pseudo, accented)', 'English (pseudo, accented)', 'ltr', 'alpha', '{en}', '{one,other}', '{one,two,few,other}', '{dashboard,emails,api_messages,platform_console}', true, 'opt_in', 900),
  ('ar-XB', 'Arabic (pseudo, right-to-left)', 'Arabic (pseudo, right-to-left)', 'rtl', 'alpha', '{en}', '{zero,one,two,few,many,other}', '{other}', '{dashboard,emails,api_messages,platform_console}', true, 'opt_in', 910),
  ('cs', 'Czech', 'Čeština', 'ltr', 'planned', '{en}', '{one,few,many,other}', '{other}', '{storefront_messages}', false, 'internal', 200),
  ('sk', 'Slovak', 'Slovenčina', 'ltr', 'planned', '{en}', '{one,few,many,other}', '{other}', '{storefront_messages}', false, 'internal', 201),
  ('uk', 'Ukrainian', 'Українська', 'ltr', 'planned', '{en}', '{one,few,many,other}', '{few,other}', '{storefront_messages}', false, 'internal', 202),
  ('hu', 'Hungarian', 'Magyar', 'ltr', 'planned', '{en}', '{one,other}', '{one,other}', '{storefront_messages}', false, 'internal', 203),
  ('ro', 'Romanian', 'Română', 'ltr', 'planned', '{en}', '{one,few,other}', '{one,other}', '{storefront_messages}', false, 'internal', 204),
  ('sv', 'Swedish', 'Svenska', 'ltr', 'planned', '{en}', '{one,other}', '{one,other}', '{storefront_messages}', false, 'internal', 205),
  ('da', 'Danish', 'Dansk', 'ltr', 'planned', '{en}', '{one,other}', '{other}', '{storefront_messages}', false, 'internal', 206),
  ('fi', 'Finnish', 'Suomi', 'ltr', 'planned', '{en}', '{one,other}', '{other}', '{storefront_messages}', false, 'internal', 207),
  ('nb', 'Norwegian Bokmål', 'Norsk bokmål', 'ltr', 'planned', '{en}', '{one,other}', '{other}', '{storefront_messages}', false, 'internal', 208),
  ('lt', 'Lithuanian', 'Lietuvių', 'ltr', 'planned', '{en}', '{one,few,many,other}', '{other}', '{storefront_messages}', false, 'internal', 209),
  ('lv', 'Latvian', 'Latviešu', 'ltr', 'planned', '{en}', '{zero,one,other}', '{other}', '{storefront_messages}', false, 'internal', 210),
  ('et', 'Estonian', 'Eesti', 'ltr', 'planned', '{en}', '{one,other}', '{other}', '{storefront_messages}', false, 'internal', 211),
  ('pt', 'Portuguese', 'Português', 'ltr', 'planned', '{en}', '{one,many,other}', '{other}', '{storefront_messages}', false, 'internal', 212),
  ('el', 'Greek', 'Ελληνικά', 'ltr', 'planned', '{en}', '{one,other}', '{other}', '{storefront_messages}', false, 'internal', 213),
  ('bg', 'Bulgarian', 'Български', 'ltr', 'planned', '{en}', '{one,other}', '{other}', '{storefront_messages}', false, 'internal', 214),
  ('hr', 'Croatian', 'Hrvatski', 'ltr', 'planned', '{en}', '{one,few,other}', '{other}', '{storefront_messages}', false, 'internal', 215),
  ('sl', 'Slovenian', 'Slovenščina', 'ltr', 'planned', '{en}', '{one,two,few,other}', '{other}', '{storefront_messages}', false, 'internal', 216)
ON CONFLICT ("code") DO NOTHING;
