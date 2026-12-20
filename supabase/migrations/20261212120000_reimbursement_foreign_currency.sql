-- Foreign-currency reimbursements.
--
-- `amount` stays the euro figure paid and booked. A receipt in another
-- currency stores its own amount beside it, with the ECB reference rate used
-- to suggest the euro figure. The member may replace that suggestion; the
-- rate is stored for reviewers even when the payout differs.

alter table "public"."reimbursements"
    add column if not exists "receipt_amount" numeric(12, 2),
    add column if not exists "receipt_currency" text,
    add column if not exists "fx_rate" numeric,
    add column if not exists "fx_rate_date" date;

alter table "public"."reimbursements"
    drop constraint if exists "reimbursements_receipt_currency_pair_check";

alter table "public"."reimbursements"
    add constraint "reimbursements_receipt_currency_pair_check"
        check (
            (
                "receipt_currency" is null
                and "receipt_amount" is null
                and "fx_rate" is null
                and "fx_rate_date" is null
            )
            or (
                "receipt_currency" is not null
                and "receipt_currency" ~ '^[A-Z]{3}$'
                and "receipt_currency" <> 'EUR'
                and "receipt_amount" is not null
                and "receipt_amount" > 0
                and (
                    ("fx_rate" is null and "fx_rate_date" is null)
                    or (
                        "fx_rate" is not null
                        and "fx_rate" > 0
                        and "fx_rate_date" is not null
                    )
                )
            )
        );

comment on column "public"."reimbursements"."receipt_amount" is
    'Amount printed on the receipt in receipt_currency; null for euro requests.';
comment on column "public"."reimbursements"."receipt_currency" is
    'ISO 4217 code of the receipt amount; never EUR (euro requests leave this null).';
comment on column "public"."reimbursements"."fx_rate" is
    'ECB units of receipt_currency per 1 EUR used to suggest the euro payout.';
comment on column "public"."reimbursements"."fx_rate_date" is
    'Publication date of fx_rate; may precede the expense date on weekends/holidays.';
