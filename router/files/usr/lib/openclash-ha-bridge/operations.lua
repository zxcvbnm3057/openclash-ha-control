local p=require('platform')
local M={}
function M.submit(action,c)
  local kind=action=='refresh' and 'refresh' or 'control'
  local function conflict()
    local owner=p.owner(kind)
    local current=owner and (p.operation(owner.operation_id) or owner)
    if current and current.action==action and (current.state=='pending' or current.state=='running') then return 202,current end
    return 409,{error=p.core.error('operation_conflict')}
  end
  if p.lock_exists(kind) then return conflict() end
  local op={operation_id=p.id(),action=action,state='pending',checked_at=os.time(),created_at=os.time(),started_at=os.time()}
  if not p.lock(kind,op) then return conflict() end
  if action~='refresh' then
    local actual=p.status(c,false)
    if actual.enabled==(action=='start') and actual.openclash_running==(action=='start') then
      op.state='succeeded'; p.save_operation(op); op.actual=p.status(c,false)
    end
  end
  p.save_operation(op)
  if op.state=='succeeded' then p.unlock(kind); return 200,op end
  return 202,op
end
function M.finish(op,success,code,c)
  op.state=success and 'succeeded' or 'failed'; op.checked_at=os.time()
  op.error=code and p.core.error(code) or p.null
  if op.action~='refresh' then
    p.save_operation(op)
    op.actual=p.status(c,false)
  end
  p.save_operation(op)
end
function M.control(op,c,deadline)
  local desired=op.action=='start'
  local before,err=p.enabled(); if before==nil then return false,err end
  if before~=desired then
    local u=p.uci()
    if not u:set('openclash','config','enable',desired and '1' or '0') then u:unload('openclash'); return false,'uci_set_failed' end
    if not u:commit('openclash') then u:unload('openclash'); return false,'uci_commit_failed' end
    u:unload('openclash')
  end
  local current,re=p.running()
  if current==nil then return false,re end
  if current~=desired then
    -- Lifecycle scripts write OpenClash history, logs and caches. A file-size
    -- limit here would also constrain those unrelated files in child processes.
    local started=os.time()
    local good,exit=p.run({'/etc/init.d/openclash',op.action},math.min(140,math.max(1,deadline-os.time()-5)),nil,false)
    op.command_exit_code=exit or (good and 0 or p.null)
    op.command_duration=os.time()-started
    if not good then op.command_warning=p.core.error('service_command_nonzero') end
    p.save_operation(op)
    if not good and (exit==126 or exit==127) then return false,'service_command_failed' end
  end
  local stable=0
  while os.time()<deadline-2 do
    local enabled,ue=p.enabled(); local running,re=p.running()
    if ue or re then return false,ue or re end
    if enabled~=desired then return false,'external_configuration_change' end
    if running==desired then stable=stable+1 else stable=0 end
    if stable>=2 then return true end
    p.nixio.nanosleep(1)
  end
  return false,op.command_warning and 'service_command_failed' or 'operation_timeout'
end
function M.job(kind,id,c)
  local op=p.operation(id)
  if not op or op.state~='pending' then error('invalid_operation') end
  op.state='running'; op.checked_at=os.time(); p.save_operation(op)
  local deadline=os.time()+175
  local success,code
  if kind=='control' then success,code=M.control(op,c,deadline)
  else success,code=require('subscriptions').refresh(c,deadline) end
  M.finish(op,success,code,c)
end
function M.tick(kind,c,recover)
  local owner=p.owner(kind)
  if not owner then
    if p.lock_exists(kind) then
      local stat=p.fs.stat(p.root..'/'..kind..'.lock')
      if stat and os.time()-stat.mtime>10 then p.unlock(kind) end
    end
    return
  end
  local op=p.operation(owner.operation_id)
  if not op then
    if os.time()-owner.created_at>10 then
      M.finish(owner,false,'queue_record_missing',c); p.unlock(kind)
    end
    return
  end
  if op.state=='running' then
    if recover then M.finish(op,false,'worker_interrupted',c); p.unlock(kind) end
  elseif op.state=='pending' then
    local success=p.run({'/usr/bin/lua','/usr/lib/openclash-ha-bridge/bridge.lua','job',kind,op.operation_id},180,nil,false)
    local latest=p.operation(op.operation_id)
    if not latest or latest.state=='running' or latest.state=='pending' then
      M.finish(latest or op,false,success and 'worker_incomplete' or 'operation_timeout',c)
    end
    p.unlock(kind)
  else p.unlock(kind) end
end
return M
