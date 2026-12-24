CREATE TABLE smokeslash_workspace (
  boundary text PRIMARY KEY,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed','expired','cleaned')),
  generation bigint NOT NULL DEFAULT 1,
  deadline bigint,
  lock_token boolean
);
CREATE TABLE smokeslash_member (
  boundary text REFERENCES smokeslash_workspace,
  actor text,
  generation bigint NOT NULL,
  PRIMARY KEY (boundary, actor)
);
