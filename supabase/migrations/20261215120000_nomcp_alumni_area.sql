-- A third Notion area for nomcp (`tum-ai/nomcp`, the TUM.ai Notion MCP):
-- `alumni`, the Alumni page (Inos Spielplatz), now shared with nomcp's
-- integration next to Home of TUM.ai (`main`) and Dev (`dev`).
--
-- Admins grant it per member like Dev, on /admin/mcp-access. Nobody gets it
-- automatically: existing rows keep their areas, and new approvals still
-- default to Main only.
--
-- `public.mcp_principal()` is unchanged (contract v3): it already returns the
-- stored areas as `access_areas`, which can now include `alumni`. nomcp drops
-- areas it doesn't know (with a warning), so apply this after the nomcp
-- release that knows `alumni`, or grant Alumni only once that is live.

alter table "public"."mcp_access"
    drop constraint "mcp_access_areas_known";

alter table "public"."mcp_access"
    add constraint "mcp_access_areas_known"
        -- Exactly the canonical sets: at least one area, no duplicates, the
        -- order main, dev, alumni, one dimension.
        check ("areas" in (
            '{main}'::text[],
            '{dev}'::text[],
            '{alumni}'::text[],
            '{main,dev}'::text[],
            '{main,alumni}'::text[],
            '{dev,alumni}'::text[],
            '{main,dev,alumni}'::text[]
        ));

comment on column "public"."mcp_access"."areas" is
    'Notion areas nomcp opens to the member while approved: a non-empty subset of {main,dev,alumni}, in that order (Home of TUM.ai, the Dev teamspace, Alumni). Reset to {main} on deny and revoke.';
