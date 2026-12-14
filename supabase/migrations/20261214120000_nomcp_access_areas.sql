-- Notion areas for nomcp (`tum-ai/nomcp`, the TUM.ai Notion MCP).
--
-- nomcp's Notion integration now covers two top-level areas: `main` (Home of
-- TUM.ai) and `dev` (the Dev teamspace page). Admins choose per member which
-- areas they get, on member-manager's /admin/mcp-access page; nomcp keeps each
-- member to their areas.
--
-- - `public.mcp_access.areas` holds the areas, at least one. New rows (and so
--   new approvals) default to Main only.
-- - Members approved before this migration keep what they had, Main and Dev.
--   Pending and denied rows start with Main, the default for their approval.
-- - `public.mcp_principal()` adds `access_areas` (contract v3): the areas
--   while approved, otherwise null.
--
-- Apply this before the nomcp release that reads `access_areas`; the old
-- function doesn't return it.

alter table "public"."mcp_access"
    add column if not exists "areas" text[] not null default '{main}'
        constraint "mcp_access_areas_known"
        -- Exactly the canonical sets: no duplicates, no other order, one dimension.
        check ("areas" in ('{main}'::text[], '{dev}'::text[], '{main,dev}'::text[]));

comment on column "public"."mcp_access"."areas" is
    'Notion areas nomcp opens to the member while approved: {main}, {dev} or {main,dev} (Home of TUM.ai, the Dev teamspace). Reset to {main} on deny and revoke.';

-- Everyone approved so far could use the whole integration, Dev included.
update "public"."mcp_access" set "areas" = '{main,dev}' where "status" = 'approved';

-- Members may read their own areas, like their status and role.
grant select ("areas") on table "public"."mcp_access" to authenticated;

-- Contract v3. Same call, the same null cases and the same side effects as v2
-- (20261102180000_nomcp_access_approval.sql); the result gains `access_areas`,
-- a JSON array of `main` and/or `dev` while approved, otherwise null.
--
-- Side effects:
-- - An active member of the TUM.ai Slack workspace without a row gets a
--   `pending` one. Anyone else gets no row and reads `pending`; nomcp denies
--   them on member_status / slack_team_ok anyway.
-- - `last_seen_at` and the last client are refreshed at most once per minute.
--
-- The client name comes from GoTrue's `auth.oauth_clients`. That table belongs
-- to the auth server, so a missing table or column only loses the name.
create or replace function "public"."mcp_principal"() returns jsonb
    language plpgsql
    volatile
    security definer
    set search_path = ''
    as $$
declare
    v_user_id uuid := auth.uid();
    v_client_id text := auth.jwt() ->> 'client_id';
    v_session_id text := auth.jwt() ->> 'session_id';
    v_principal jsonb;
    v_access public.mcp_access%rowtype;
    v_has_row boolean;
    v_eligible boolean;
    v_needs_insert boolean;
    v_needs_touch boolean;
    v_client_name text;
begin
    if v_client_id is null or v_user_id is null then
        return null;
    end if;

    -- Revoking the app's grant (or signing out everywhere) deletes its
    -- session; its access tokens stay valid until they expire, so check.
    if v_session_id is not null and not exists (
        select 1 from auth.sessions s where s.id = v_session_id::uuid
    ) then
        return null;
    end if;

    select jsonb_build_object(
        'user_id', m.user_id,
        'display_name', coalesce(
            nullif(btrim(concat_ws(' ', btrim(m.given_name), btrim(m.surname))), ''),
            nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
            nullif(btrim(u.raw_user_meta_data ->> 'name'), '')
        ),
        'email', u.email,
        'member_status', m.member_status,
        'slack_team_ok', exists (
            select 1
            from auth.identities i
            where i.user_id = m.user_id
              and i.provider = 'slack_oidc'
              and btrim(i.identity_data -> 'custom_claims' ->> 'https://slack.com/team_id') = 'T01288YLP16'
        )
    )
    into v_principal
    from public.members m
    left join auth.users u on u.id = m.user_id
    where m.user_id = v_user_id;

    if v_principal is null then
        return null;
    end if;

    select * into v_access from public.mcp_access a where a.user_id = v_user_id;
    v_has_row := found;
    v_eligible := v_principal ->> 'member_status' = 'active'
        and (v_principal ->> 'slack_team_ok')::boolean;
    v_needs_insert := not v_has_row and v_eligible;
    v_needs_touch := v_has_row and (
        v_access.last_seen_at is null
        or v_access.last_seen_at < now() - interval '1 minute'
    );

    if v_needs_insert or v_needs_touch then
        begin
            select c.client_name into v_client_name
            from auth.oauth_clients c
            where c.id = v_client_id::uuid;
        exception
            when undefined_table or undefined_column or insufficient_privilege
                or invalid_text_representation then
                v_client_name := null;
        end;
    end if;

    if v_needs_insert then
        insert into public.mcp_access (
            user_id, status, requested_at, last_seen_at, last_client_id, last_client_name
        )
        values (v_user_id, 'pending', now(), now(), v_client_id, v_client_name)
        on conflict (user_id) do nothing;
        select * into v_access from public.mcp_access a where a.user_id = v_user_id;
    elsif v_needs_touch then
        update public.mcp_access a
        set last_seen_at = now(),
            last_client_id = v_client_id,
            last_client_name = v_client_name
        where a.user_id = v_user_id
        returning * into v_access;
    end if;

    return v_principal || jsonb_build_object(
        'access_status', coalesce(v_access.status, 'pending'),
        'access_role', case when v_access.status = 'approved' then v_access.role end,
        'access_areas', case when v_access.status = 'approved' then to_jsonb(v_access.areas) end
    );
end;
$$;

comment on function "public"."mcp_principal"() is
    'The member an OAuth app token belongs to and their nomcp access (contract v3). Null unless the JWT has client_id.';

revoke all on function "public"."mcp_principal"() from public, anon;
grant execute on function "public"."mcp_principal"() to authenticated;
