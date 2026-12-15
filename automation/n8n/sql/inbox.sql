-- Apply as a dedicated trusted owner, not as the n8n runtime login.
BEGIN;
CREATE SCHEMA IF NOT EXISTS readline_distribution;
REVOKE ALL ON SCHEMA readline_distribution FROM PUBLIC;
SET LOCAL search_path = readline_distribution, pg_catalog;
ALTER DEFAULT PRIVILEGES IN SCHEMA readline_distribution REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TABLE IF NOT EXISTS article_head (
  article_id uuid PRIMARY KEY, version bigint NOT NULL, event_id uuid NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox (
  event_id uuid PRIMARY KEY,
  article_id uuid NOT NULL,
  version bigint NOT NULL,
  event jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(article_id, version)
);
CREATE TABLE IF NOT EXISTS x_destination (
  event_id uuid PRIMARY KEY REFERENCES inbox,
  state text NOT NULL CHECK (state IN ('queued','generating','awaiting_approval',
    'dry_run','ready','checking','sending','superseded','failed','uncertain','posted')),
  preview jsonb,
  preview_hash text,
  live_preview boolean NOT NULL DEFAULT false,
  approved_at timestamptz,
  generation_attempts int NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease uuid,
  lease_until timestamptz,
  send_attempts int NOT NULL DEFAULT 0,
  result text,
  post_id text,
  post_url text
);
ALTER TABLE x_destination ADD COLUMN IF NOT EXISTS generation_armed boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS x_work_index ON x_destination(state, next_attempt, lease_until);
REVOKE ALL ON ALL TABLES IN SCHEMA readline_distribution FROM PUBLIC;

CREATE OR REPLACE FUNCTION ingest(p_event jsonb) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, readline_distribution, pg_temp AS $$
DECLARE
  aid uuid := (p_event->>'articleId')::uuid;
  eid uuid := (p_event->>'eventId')::uuid;
  seq bigint := (p_event->>'publicationVersion')::bigint;
  stored jsonb;
  head article_head;
BEGIN
  PERFORM pg_advisory_xact_lock(81001, hashtext(eid::text));
  PERFORM pg_advisory_xact_lock(81002, hashtext(aid::text));
  SELECT event INTO stored FROM inbox WHERE event_id = eid;
  IF FOUND THEN
    RETURN CASE WHEN stored = p_event THEN 202 ELSE 409 END;
  END IF;
  IF EXISTS (SELECT FROM inbox WHERE article_id=aid AND version=seq) THEN RETURN 409; END IF;
  SELECT * INTO head FROM article_head WHERE article_id=aid FOR UPDATE;
  INSERT INTO inbox(event_id,article_id,version,event) VALUES (eid,aid,seq,p_event);
  IF head.version >= seq THEN
    INSERT INTO x_destination(event_id,state) VALUES (eid,'superseded');
  ELSE
    INSERT INTO article_head VALUES (aid,seq,eid) ON CONFLICT (article_id)
      DO UPDATE SET version=EXCLUDED.version,event_id=EXCLUDED.event_id;
    INSERT INTO x_destination(event_id,state) VALUES (eid,'queued');
    UPDATE x_destination d SET state='superseded',lease=NULL,lease_until=NULL
    FROM inbox i WHERE d.event_id=i.event_id AND i.article_id=aid AND i.version<seq
      AND d.state IN ('queued','generating','awaiting_approval','dry_run','ready','checking');
  END IF;
  RETURN 202;
END $$;

CREATE OR REPLACE FUNCTION claim_preview() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, readline_distribution, pg_temp AS $$
DECLARE work record;
BEGIN
  UPDATE x_destination SET state='failed', result='preview_attempts_exhausted', lease=NULL, lease_until=NULL
    WHERE state='generating' AND lease_until<=clock_timestamp() AND generation_attempts>=3;
  WITH candidate AS (
    SELECT d.event_id FROM x_destination d JOIN article_head h USING (event_id)
    WHERE generation_attempts<3 AND (
      (state='queued' AND next_attempt<=clock_timestamp()) OR (state='generating' AND lease_until<=clock_timestamp()))
    ORDER BY next_attempt,d.event_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
  ), claimed AS (
    UPDATE x_destination d SET state='generating', lease=gen_random_uuid(), lease_until=clock_timestamp()+interval '2 minutes',
      generation_armed=false FROM candidate c WHERE d.event_id=c.event_id RETURNING d.*
  ) SELECT i.event, c.lease INTO work FROM claimed c JOIN inbox i USING(event_id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN to_jsonb(work);
END $$;

-- Reserve a model attempt only after authoritative readiness. A crash
-- after arming is conservatively counted; an expired preflight is not.
CREATE OR REPLACE FUNCTION arm_preview(eid uuid, token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, readline_distribution, pg_temp AS $$
BEGIN
  PERFORM 1 FROM article_head WHERE event_id=eid FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE x_destination SET generation_armed=true, generation_attempts=generation_attempts+1
    WHERE event_id=eid AND state='generating' AND lease=token AND lease_until>clock_timestamp()
      AND NOT generation_armed AND generation_attempts<3;
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION finish_preview(eid uuid, token uuid, decision text, preview_value jsonb, live boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, readline_distribution, pg_temp AS $$
BEGIN
  IF decision NOT IN ('ok','retry','superseded','unavailable') THEN RETURN false; END IF;
  UPDATE x_destination d SET preview=preview_value,
    preview_hash=CASE WHEN decision='ok' THEN encode(sha256(convert_to(preview_value::text,'UTF8')),'hex') END,
    live_preview=decision='ok' AND live,
    state=CASE
      WHEN decision='superseded' THEN 'superseded'
      WHEN decision='unavailable' THEN 'queued'
      WHEN decision='retry' THEN CASE WHEN generation_attempts>=3 THEN 'failed' ELSE 'queued' END
      WHEN i.event->>'eventType'='article.updated' THEN 'awaiting_approval'
      WHEN live THEN 'ready' ELSE 'dry_run' END,
    result=CASE decision WHEN 'retry' THEN 'preview_unavailable' WHEN 'unavailable' THEN 'status_unavailable' END,
    next_attempt=clock_timestamp()+CASE WHEN decision IN ('retry','unavailable') THEN interval '1 minute' ELSE interval '0' END,
    lease=NULL,lease_until=NULL,generation_armed=false
  FROM inbox i JOIN article_head h USING(event_id)
  WHERE d.event_id=eid AND i.event_id=eid AND d.lease=token AND d.state='generating' AND d.lease_until>clock_timestamp()
    AND d.generation_armed=(decision IN ('ok','retry'));
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION approve(eid uuid, hash text, live boolean) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, readline_distribution, pg_temp AS $$
DECLARE d x_destination;
BEGIN
  PERFORM 1 FROM article_head WHERE event_id=eid FOR UPDATE;
  IF NOT FOUND THEN RETURN 409; END IF;
  SELECT x.* INTO d FROM x_destination x JOIN inbox i USING(event_id)
    WHERE x.event_id=eid AND i.event->>'eventType'='article.updated' FOR UPDATE OF x;
  IF NOT FOUND OR d.preview_hash IS DISTINCT FROM hash THEN RETURN 409; END IF;
  IF d.approved_at IS NOT NULL THEN RETURN 200; END IF;
  IF d.state<>'awaiting_approval' THEN RETURN 409; END IF;
  UPDATE x_destination SET approved_at=clock_timestamp(),state=CASE WHEN live_preview AND live IS TRUE THEN 'ready' ELSE 'dry_run' END
    WHERE event_id=eid;
  RETURN 200;
END $$;

CREATE OR REPLACE FUNCTION claim_send(live boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, readline_distribution, pg_temp AS $$
DECLARE work record;
BEGIN
  -- A worker could have sent then crashed before receiving or persisting its receipt.
  UPDATE x_destination SET state='uncertain',result='sending_lease_expired',lease=NULL,lease_until=NULL
    WHERE state='sending' AND lease_until<=clock_timestamp();
  IF live IS NOT TRUE THEN RETURN NULL; END IF;
  WITH candidate AS (
    SELECT d.event_id FROM x_destination d JOIN article_head h USING(event_id) JOIN inbox i USING(event_id)
    WHERE d.live_preview AND d.send_attempts=0 AND (i.event->>'eventType'='article.published' OR d.approved_at IS NOT NULL)
      AND ((d.state='ready' AND d.next_attempt<=clock_timestamp()) OR (d.state='checking' AND d.lease_until<=clock_timestamp()))
    ORDER BY d.next_attempt,d.event_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
  ), claimed AS (
    UPDATE x_destination d SET state='checking',lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '45 seconds'
      FROM candidate c WHERE d.event_id=c.event_id RETURNING d.event_id,d.lease,d.preview
  ) SELECT * INTO work FROM claimed;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN to_jsonb(work);
END $$;

CREATE OR REPLACE FUNCTION arm_send(eid uuid, token uuid, verdict text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, readline_distribution, pg_temp AS $$
DECLARE work jsonb;
BEGIN
  IF verdict NOT IN ('current','withdrawn','unavailable') THEN RETURN NULL; END IF;
  PERFORM 1 FROM article_head WHERE event_id=eid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE x_destination d SET
    state=CASE verdict WHEN 'current' THEN 'sending' WHEN 'withdrawn' THEN 'superseded' ELSE 'ready' END,
    send_attempts=CASE WHEN verdict='current' THEN 1 ELSE 0 END,
    lease=CASE WHEN verdict='current' THEN token END,
    lease_until=CASE WHEN verdict='current' THEN clock_timestamp()+interval '2 minutes' END,
    next_attempt=clock_timestamp()+interval '1 minute'
  WHERE d.event_id=eid AND d.state='checking' AND d.lease=token AND d.lease_until>clock_timestamp()
  RETURNING jsonb_build_object('eventId',eid,'lease',token,'text',preview->>'text') INTO work;
  RETURN CASE WHEN verdict='current' THEN work END;
END $$;

CREATE OR REPLACE FUNCTION finish_send(eid uuid, token uuid, outcome text, receipt text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, readline_distribution, pg_temp AS $$
BEGIN
  IF outcome NOT IN ('posted','failed','uncertain') THEN RETURN false; END IF;
  IF outcome='posted' AND (receipt IS NULL OR receipt !~ '^[0-9]{1,32}$') THEN RETURN false; END IF;
  UPDATE x_destination SET state=outcome,result=outcome,lease=NULL,lease_until=NULL,
    post_id=CASE WHEN outcome='posted' THEN receipt END,
    post_url=CASE WHEN outcome='posted' THEN 'https://x.com/i/web/status/'||receipt END
   WHERE event_id=eid AND state='sending' AND lease=token;
  RETURN FOUND;
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA readline_distribution FROM PUBLIC;
COMMIT;
