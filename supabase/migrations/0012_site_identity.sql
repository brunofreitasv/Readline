alter table public.site_settings
  alter column title_pt set default 'Caderno técnico',
  alter column title_en set default 'Technical notebook',
  add column site_title text not null default 'readline',
  add column browser_title text not null default 'Readline',
  add column slogan_pt text not null default 'Engenharia na fronteira.',
  add column slogan_en text not null default 'Engineering at the frontier.',
  add constraint site_title_valid check (char_length(btrim(site_title)) between 1 and 64),
  add constraint browser_title_valid check (char_length(btrim(browser_title)) between 1 and 64),
  add constraint slogan_pt_valid check (char_length(btrim(slogan_pt)) between 1 and 160),
  add constraint slogan_en_valid check (char_length(btrim(slogan_en)) between 1 and 160),
  add constraint site_identity_no_line_breaks check (
    site_title !~ E'[\\r\\n]' and browser_title !~ E'[\\r\\n]'
    and slogan_pt !~ E'[\\r\\n]' and slogan_en !~ E'[\\r\\n]'
  );
