-- Deleting a job is for directors.
--
-- Until now one rule let anyone at the firm do anything to the firm's jobs, deleting included.
-- Deleting a job takes its time logs and documents with it and cannot be undone, so it now
-- needs a director. Everyone at the firm can still see, create and change the firm's jobs.
-- (Undoing an import also deletes jobs. That was already a director-only page.)

drop policy if exists jobs_company on public.jobs;
drop policy if exists jobs_select on public.jobs;
drop policy if exists jobs_insert on public.jobs;
drop policy if exists jobs_update on public.jobs;
drop policy if exists jobs_delete on public.jobs;

create policy jobs_select on public.jobs for select to authenticated
  using (company_id = (select private.my_company_id()));

create policy jobs_insert on public.jobs for insert to authenticated
  with check (company_id = (select private.my_company_id()));

create policy jobs_update on public.jobs for update to authenticated
  using (company_id = (select private.my_company_id()))
  with check (company_id = (select private.my_company_id()));

create policy jobs_delete on public.jobs for delete to authenticated
  using (company_id = (select private.my_company_id()) and (select private.is_director()));
