-- Runs the Blocks push function every minute. The secret is read from
-- app_secret at call time so it never appears in the job definition.
select cron.schedule('blocks-notify', '* * * * *', $$
  select net.http_get(url := 'https://nalxowbclhvopjqkvweh.supabase.co/functions/v1/blocks-notify?k='
    || (select value from public.app_secret where name = 'cron_secret'))
$$);
