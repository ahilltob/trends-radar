-- Serialize all writers through the journal append RPC, including service-role clients.
revoke all on public.trends_radar_events from public, anon, authenticated, service_role;
revoke all on sequence public.trends_radar_events_seq_seq from public, anon, authenticated, service_role;
grant select on public.trends_radar_events to service_role;
alter function public.append_trends_radar_events(jsonb) security definer;
