-- SB 360 cloud workspace API
-- Existing base tables: profiles, teams, tasks, task_assignments, task_updates.
-- These RPCs keep the browser away from service-role credentials and enforce role/assignment checks.

create or replace function public.sb360_workspace_snapshot()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_team_id uuid;
  v_result jsonb;
begin
  if v_uid is null then raise exception 'Authentication required'; end if;
  select role into v_role from public.profiles where id = v_uid;
  if v_role is null then raise exception 'Profile not found'; end if;

  select id into v_team_id from public.teams order by created_at nulls first limit 1;
  if v_team_id is null and v_role in ('admin','manager') then
    insert into public.teams(team_name, created_by)
    values ('SB 360 Team', v_uid) returning id into v_team_id;
  end if;

  select jsonb_build_object(
    'team_id', v_team_id,
    'role', v_role,
    'profiles', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'full_name', p.full_name, 'email', p.email,
        'username', p.username, 'role', p.role
      ) order by p.full_name)
      from public.profiles p
      where v_role in ('admin','manager') or p.id = v_uid
    ), '[]'::jsonb),
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'team_id', t.team_id, 'title', t.title,
        'description', t.description, 'priority', t.priority,
        'start_date', t.start_date, 'deadline', t.deadline,
        'created_by', t.created_by, 'created_at', t.created_at,
        'assignments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', a.id, 'user_id', a.user_id, 'status', a.status,
            'progress_percent', a.progress_percent,
            'updated_at', a.updated_at
          ))
          from public.task_assignments a where a.task_id = t.id
            and (v_role in ('admin','manager') or a.user_id = v_uid)
        ), '[]'::jsonb),
        'updates', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', u.id, 'assignment_id', u.assignment_id,
            'author_id', u.author_id, 'comment', u.comment,
            'old_status', u.old_status, 'new_status', u.new_status,
            'old_progress', u.old_progress, 'new_progress', u.new_progress,
            'created_at', u.created_at
          ) order by u.created_at)
          from public.task_updates u where u.task_id = t.id
            and (v_role in ('admin','manager') or u.assignment_id in (select a2.id from public.task_assignments a2 where a2.task_id = t.id and a2.user_id = v_uid))
        ), '[]'::jsonb)
      ) order by t.created_at desc)
      from public.tasks t
      where (v_role in ('admin','manager') and (v_team_id is null or t.team_id = v_team_id))
         or exists (select 1 from public.task_assignments a where a.task_id = t.id and a.user_id = v_uid)
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.sb360_save_task(
  p_task_id uuid,
  p_title text,
  p_description text,
  p_priority text,
  p_start_date date,
  p_deadline date,
  p_assignee_ids uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_team_id uuid;
  v_task_id uuid := coalesce(p_task_id, gen_random_uuid());
  v_assignee uuid;
begin
  if v_uid is null then raise exception 'Authentication required'; end if;
  select role into v_role from public.profiles where id = v_uid;
  if v_role not in ('admin','manager') then raise exception 'Only Admin or Manager can assign tasks'; end if;
  if nullif(trim(p_title),'') is null then raise exception 'Task title is required'; end if;
  if p_priority not in ('Low','Medium','High') then raise exception 'Invalid priority'; end if;

  select id into v_team_id from public.teams order by created_at nulls first limit 1;
  if v_team_id is null then
    insert into public.teams(team_name, created_by) values ('SB 360 Team',v_uid) returning id into v_team_id;
  end if;

  insert into public.tasks(id,team_id,title,description,priority,start_date,deadline,created_by)
  values(v_task_id,v_team_id,trim(p_title),p_description,p_priority,p_start_date,p_deadline,v_uid)
  on conflict(id) do update set
    title=excluded.title, description=excluded.description, priority=excluded.priority,
    start_date=excluded.start_date, deadline=excluded.deadline, updated_at=now()
  where public.tasks.team_id = v_team_id;

  if not found then raise exception 'Task not found in your team'; end if;

  delete from public.task_assignments
  where task_id=v_task_id and (p_assignee_ids is null or user_id <> all(p_assignee_ids));

  if p_assignee_ids is not null then
    foreach v_assignee in array p_assignee_ids loop
      if not exists(select 1 from public.profiles where id=v_assignee) then
        raise exception 'Assignee profile not found';
      end if;
      if not exists (
        select 1 from public.task_assignments
        where task_id=v_task_id and user_id=v_assignee
      ) then
        insert into public.task_assignments(task_id,user_id,status,progress_percent)
        values(v_task_id,v_assignee,'Pending',0);
      end if;
    end loop;
  end if;
  return v_task_id;
end;
$$;

create or replace function public.sb360_update_assignment(
  p_assignment_id uuid,
  p_status text,
  p_progress integer,
  p_comment text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_old public.task_assignments%rowtype;
  v_new_progress integer;
begin
  if v_uid is null then raise exception 'Authentication required'; end if;
  if p_status not in ('Pending','In Progress','On Hold','Completed') then raise exception 'Invalid status'; end if;
  if p_progress < 0 or p_progress > 100 then raise exception 'Progress must be 0 to 100'; end if;

  select * into v_old from public.task_assignments where id=p_assignment_id;
  if not found then raise exception 'Assignment not found'; end if;
  if v_old.user_id <> v_uid and not public.is_manager() then raise exception 'Not allowed to update this assignment'; end if;

  v_new_progress := case when p_status='Completed' then 100 when p_status='Pending' then 0 else least(99,p_progress) end;
  update public.task_assignments
  set status=p_status, progress_percent=v_new_progress, updated_at=now()
  where id=p_assignment_id;

  if nullif(trim(p_comment),'') is not null or v_old.status <> p_status or v_old.progress_percent <> v_new_progress then
    insert into public.task_updates(task_id,assignment_id,author_id,comment,old_status,new_status,old_progress,new_progress)
    values(v_old.task_id,v_old.id,v_uid,nullif(trim(p_comment),''),v_old.status,p_status,v_old.progress_percent,v_new_progress);
  end if;
end;
$$;

revoke all on function public.sb360_workspace_snapshot() from public, anon;\nrevoke all on function public.sb360_save_task(uuid,text,text,text,date,date,uuid[]) from public, anon;\nrevoke all on function public.sb360_update_assignment(uuid,text,integer,text) from public, anon;\ngrant execute on function public.sb360_workspace_snapshot() to authenticated;
grant execute on function public.sb360_save_task(uuid,text,text,text,date,date,uuid[]) to authenticated;
grant execute on function public.sb360_update_assignment(uuid,text,integer,text) to authenticated;
