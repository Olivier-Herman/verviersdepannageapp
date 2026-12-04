-- Épave à décider (Olivier 04/12/2026) : à chaque abandon volontaire ou mise en épave, Axel décide si le véhicule
-- part chez CPR ou chez lui ; relais à Momo après 48 h ; l'étiquette sort au parc avec la mauvaise mention barrée.
alter table public.incoming_missions
  add column if not exists epave_demande_at   timestamptz,
  add column if not exists epave_demande_by   uuid,
  add column if not exists epave_origine      text check (epave_origine in ('abandon', 'epave', 'parti')),
  add column if not exists epave_decision     text check (epave_decision in ('cpr', 'axel')),
  add column if not exists epave_decision_at  timestamptz,
  add column if not exists epave_decision_by  uuid,
  add column if not exists epave_rappel_at    timestamptz,
  add column if not exists epave_relais_at    timestamptz,
  add column if not exists epave_alerte_at    timestamptz;

create index if not exists incoming_missions_epave_a_decider_idx
  on public.incoming_missions (epave_demande_at)
  where epave_demande_at is not null and epave_decision is null;

insert into public.app_settings (key, value) values
  ('epave_decideurs_mails',   '["axelhigny@hotmail.com","axel@verviersdepannage.be"]'),
  ('epave_decideurs_comptes', '["axel@verviersdepannage.be"]'),
  ('epave_relais_mails',      '["momo@verviersdepannage.be"]'),
  ('epave_relais_comptes',    '["momo@verviersdepannage.be","bureaumomo@verviersdepannage.be"]')
on conflict (key) do nothing;

notify pgrst, 'reload schema';
