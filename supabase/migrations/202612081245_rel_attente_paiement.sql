-- Relivraison en attente du paiement du client (Olivier 08/12/2026, 1VJF340 / 10242856) :
-- la relivraison est créée (donc facturable avec le dossier) mais ne s'attribue pas tant que
-- le client n'a pas payé. Levée automatique quand la facture est soldée, ou à la main au dispatch.
alter table public.incoming_missions
  add column if not exists attente_paiement_at  timestamptz,
  add column if not exists attente_paiement_par uuid references public.users(id) on delete set null;

create index if not exists incoming_missions_attente_paiement_idx
  on public.incoming_missions (attente_paiement_at)
  where attente_paiement_at is not null;

notify pgrst, 'reload schema';
