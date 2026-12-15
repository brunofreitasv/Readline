-- Apply as inbox owner with psql. Provision this login via the operator's secret store.
GRANT USAGE ON SCHEMA readline_distribution TO readline_n8n_workflow;
GRANT EXECUTE ON FUNCTION readline_distribution.ingest(jsonb),
  readline_distribution.claim_preview(),
  readline_distribution.arm_preview(uuid,uuid),
  readline_distribution.finish_preview(uuid,uuid,text,jsonb,boolean),
  readline_distribution.approve(uuid,text,boolean),
  readline_distribution.claim_send(boolean),
  readline_distribution.arm_send(uuid,uuid,text),
  readline_distribution.finish_send(uuid,uuid,text,text)
TO readline_n8n_workflow;
