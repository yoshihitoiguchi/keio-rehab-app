-- v57：保護者からのメッセージに、指導者がスタンプ（確認しました／いいね／がんばろう）を付ける（作者の指示 2026-12-20）
--   guardian_message_reactions：保護者とのやり取り（guardian_messages）の1件に、指導者が立場ごとに付ける。
--     同じメッセージ・同じ立場・同じ種類は1件だけ（もう一度押すと取り消し＝行の削除）。保護者のメッセージにだけ付けられる。
--   読み書きできるのは、その子と同じ組織の人（指導者）だけ。保護者は guardian_messages_list() の reactions で読む。
--   子どもの練習ノートへのスタンプは、今までの report_reactions（v39）を使う。保護者は guardian_reports() の reactions で読む。
--   表の追加と関数の置き換えだけ。戻し方：drop table public.guardian_message_reactions; と v54 の guardian_messages_list()・guardian_reports() を流し直す。

create table if not exists public.guardian_message_reactions (
  id bigint generated always as identity primary key,
  message_id bigint not null references public.guardian_messages(id) on delete cascade,
  player_id text not null references public.players(id) on delete cascade,
  author_role text not null check (author_role in ('coach', 'student_trainer', 'trainer', 'doctor')),
  kind text not null check (kind in ('seen', 'good', 'cheer')),
  created_at timestamptz not null default now(),
  unique (message_id, author_role, kind)
);
create index if not exists guardian_message_reactions_player_idx on public.guardian_message_reactions (player_id, message_id);

do $v57rls$
begin
  alter table public.guardian_message_reactions enable row level security;
  drop policy if exists "resprint org read" on public.guardian_message_reactions;
  drop policy if exists "resprint org insert" on public.guardian_message_reactions;
  drop policy if exists "resprint org delete" on public.guardian_message_reactions;
  create policy "resprint org read" on public.guardian_message_reactions for select to authenticated
    using (public.resprint_can_access_player(player_id));
  create policy "resprint org insert" on public.guardian_message_reactions for insert to authenticated
    with check (public.resprint_can_access_player(player_id)
                and exists (select 1 from public.guardian_messages m
                            where m.id = message_id and m.player_id = guardian_message_reactions.player_id and m.sender = 'guardian'));
  create policy "resprint org delete" on public.guardian_message_reactions for delete to authenticated
    using (public.resprint_can_access_player(player_id));
  revoke all on public.guardian_message_reactions from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.guardian_message_reactions from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.guardian_message_reactions from authenticated;
    grant select, insert, delete on public.guardian_message_reactions to authenticated;
  end if;
end
$v57rls$;

-- 保護者の一覧に、各メッセージのスタンプ（立場と種類）を足す
create or replace function public.guardian_messages_list(p_player_id text)
returns json
language plpgsql stable security definer set search_path = ''
as $fn$
begin
  if not public.resprint_is_guardian_of(p_player_id) then
    raise exception 'このやり取りは見られません' using errcode = '42501';
  end if;
  return coalesce((select json_agg(json_build_object(
                     'id', m.id, 'sender', m.sender, 'staff_role', m.staff_role, 'guardian_name', m.guardian_name,
                     'content', m.content, 'created_at', m.created_at,
                     'reactions', coalesce((select json_agg(json_build_object('kind', x.kind, 'author_role', x.author_role) order by x.id)
                                            from public.guardian_message_reactions x where x.message_id = m.id), '[]'::json))
                     order by m.created_at, m.id)
                     from public.guardian_messages m where m.player_id = p_player_id), '[]'::json);
end
$fn$;

-- 保護者が見る練習ノートに、指導者のスタンプ（report_reactions）を足す
create or replace function public.guardian_reports(p_player_id text, p_days integer default 60)
returns json
language plpgsql stable security definer set search_path = ''
as $fn$
begin
  if not public.resprint_is_guardian_of(p_player_id) then
    raise exception 'この記録は見られません' using errcode = '42501';
  end if;
  return coalesce((
    select json_agg(json_build_object(
             'id', r.id, 'date', r.date, 'created_at', r.created_at,
             'practice_places', r.practice_places, 'practice_content', r.practice_content,
             'vas', r.vas, 'fatigue', r.fatigue, 'mental', r.mental,
             'pain_sites', (select coalesce(json_agg(s.site order by s.id), '[]'::json) from public.report_pain_sites s where s.report_id = r.id),
             'attachment', (select json_build_object('id', m.id, 'kind', m.kind, 'storage_path', m.storage_path, 'public_url', m.public_url)
                              from public.media_attachments m where m.id = r.attachment_id),
             'reactions', (select coalesce(json_agg(json_build_object('kind', x.kind, 'author_role', x.author_role) order by x.id), '[]'::json)
                             from public.report_reactions x where x.report_id = r.id))
           order by r.date desc, r.id desc)
      from public.reports r
     where r.player_id = p_player_id
       and r.date >= to_char((now() at time zone 'Asia/Tokyo')::date - least(greatest(coalesce(p_days, 60), 1), 120), 'YYYY-MM-DD')
  ), '[]'::json);
end
$fn$;

notify pgrst, 'reload schema';

select 'guardian_message_reactions' as item, (select (to_regclass('public.guardian_message_reactions') is not null)::text) as value;
