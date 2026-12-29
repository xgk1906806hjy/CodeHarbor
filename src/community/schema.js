function initCommunity(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS contents (
      search_id INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('blog', 'tool', 'requirement')),
      author_id TEXT NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      body TEXT NOT NULL,
      category TEXT NOT NULL,
      tags TEXT NOT NULL CHECK(json_valid(tags)),
      cover_url TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT '',
      budget INTEGER NOT NULL DEFAULT 0 CHECK (budget >= 0),
      deadline TEXT NOT NULL DEFAULT '',
      stage TEXT NOT NULL DEFAULT 'open' CHECK(stage IN ('open','discussing','completed','closed')),
      status TEXT NOT NULL CHECK(status IN ('draft','pending','published','hidden','rejected')),
      moderation_note TEXT NOT NULL DEFAULT '',
      views INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      published_at TEXT,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS contents_public ON contents(status, type, published_at DESC) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS contents_author ON contents(author_id, updated_at DESC) WHERE deleted_at IS NULL;

    -- Record only successful increments, in the same SQLite statement as the lifetime count.
    CREATE TABLE IF NOT EXISTS insight_tracking (
      id INTEGER PRIMARY KEY CHECK(id=1), started_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO insight_tracking VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
    CREATE TABLE IF NOT EXISTS content_daily_views (
      content_id TEXT NOT NULL REFERENCES contents(id),
      day TEXT NOT NULL,
      views INTEGER NOT NULL CHECK(views>0),
      PRIMARY KEY(content_id, day)
    );
    CREATE INDEX IF NOT EXISTS views_by_day ON content_daily_views(day);
    CREATE TRIGGER IF NOT EXISTS record_content_view AFTER UPDATE OF views ON contents
      WHEN new.views=old.views+1 AND new.type IN ('blog','tool')
        AND new.status='published' AND new.deleted_at IS NULL
        AND EXISTS(SELECT 1 FROM users WHERE id=new.author_id AND status='active')
      BEGIN
        INSERT INTO content_daily_views(content_id,day,views) VALUES(new.id,date('now'),1)
        ON CONFLICT(content_id,day) DO UPDATE SET views=views+1;
      END;

    CREATE INDEX IF NOT EXISTS tools_by_url ON contents(rtrim(url,'/')) WHERE type='tool';
    CREATE TABLE IF NOT EXISTS ai_candidates (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      content_id TEXT REFERENCES contents(id),
      revision TEXT NOT NULL,
      proposed TEXT NOT NULL CHECK(json_valid(proposed)),
      fingerprint TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      author_id TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ai_pending_url ON ai_candidates(rtrim(url,'/')) WHERE status='pending';
    CREATE UNIQUE INDEX IF NOT EXISTS ai_suppressed ON ai_candidates(fingerprint) WHERE status!='approved';
    CREATE INDEX IF NOT EXISTS ai_queue ON ai_candidates(status,created_at DESC);
    CREATE TABLE IF NOT EXISTS ai_link_checks (
      content_id TEXT PRIMARY KEY REFERENCES contents(id),
      url TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('available','missing','restricted','redirect','timeout','error')),
      checked_at TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS clear_link_check AFTER UPDATE OF url ON contents WHEN old.url<>new.url BEGIN
      DELETE FROM ai_link_checks WHERE content_id=new.id;
    END;

    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL CHECK(kind IN ('avatar','cover','body')),
      digest TEXT NOT NULL,
      width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 1920),
      height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 1920),
      data BLOB NOT NULL CHECK(length(data) BETWEEN 1 AND 2097152),
      created_at TEXT NOT NULL,
      UNIQUE(owner_id, kind, digest)
    );
    CREATE TABLE IF NOT EXISTS content_media (
      content_id TEXT NOT NULL REFERENCES contents(id),
      media_id TEXT NOT NULL REFERENCES media(id),
      PRIMARY KEY(content_id, media_id)
    );
    CREATE INDEX IF NOT EXISTS media_contents ON content_media(media_id, content_id);

    -- External content avoids a second copy of Markdown. Updates to view counts skip reindexing.
    CREATE VIRTUAL TABLE IF NOT EXISTS content_search USING fts5(
      title, summary, body, category, tags, platform, language,
      content='contents', content_rowid='search_id', tokenize='trigram'
    );
    CREATE TRIGGER IF NOT EXISTS index_created_content AFTER INSERT ON contents BEGIN
      INSERT INTO content_search(rowid,title,summary,body,category,tags,platform,language)
      VALUES(new.search_id,new.title,new.summary,new.body,new.category,new.tags,new.platform,new.language);
    END;
    CREATE TRIGGER IF NOT EXISTS index_edited_content
      AFTER UPDATE OF title,summary,body,category,tags,platform,language ON contents
      WHEN old.title != new.title OR old.summary != new.summary OR old.body != new.body OR old.category != new.category
        OR old.tags != new.tags OR old.platform != new.platform OR old.language != new.language
      BEGIN
      INSERT INTO content_search(content_search,rowid,title,summary,body,category,tags,platform,language)
      VALUES('delete',old.search_id,old.title,old.summary,old.body,old.category,old.tags,old.platform,old.language);
      INSERT INTO content_search(rowid,title,summary,body,category,tags,platform,language)
      VALUES(new.search_id,new.title,new.summary,new.body,new.category,new.tags,new.platform,new.language);
    END;

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      content_id TEXT NOT NULL REFERENCES contents(id),
      author_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published','hidden')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS content_comments ON comments(content_id, status, created_at DESC) WHERE deleted_at IS NULL;
    CREATE TABLE IF NOT EXISTS tool_reviews (
      id TEXT PRIMARY KEY,
      content_id TEXT NOT NULL REFERENCES contents(id),
      author_id TEXT NOT NULL REFERENCES users(id),
      rating INTEGER NOT NULL CHECK(typeof(rating)='integer' AND rating BETWEEN 1 AND 5),
      body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
      status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published','hidden')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_tool_review ON tool_reviews(content_id, author_id) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS tool_review_list ON tool_reviews(content_id, status, updated_at DESC) WHERE deleted_at IS NULL;
    CREATE TABLE IF NOT EXISTS requirement_responses (
      id TEXT PRIMARY KEY,
      content_id TEXT NOT NULL REFERENCES contents(id),
      author_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(content_id, author_id)
    );
    CREATE INDEX IF NOT EXISTS response_author ON requirement_responses(author_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS requirement_watches (
      content_id TEXT NOT NULL REFERENCES contents(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      PRIMARY KEY(content_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS watches_by_user ON requirement_watches(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS interactions (
      user_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL CHECK(action IN ('likes','favorites','follows')),
      target_type TEXT NOT NULL CHECK(target_type IN ('blog','tool','requirement','comment','user')),
      target_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(user_id, action, target_type, target_id)
    );
    CREATE INDEX IF NOT EXISTS interaction_totals ON interactions(action, target_type, target_id);
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      read_at TEXT
    );
    CREATE INDEX IF NOT EXISTS user_notifications ON notifications(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      resolved_by TEXT REFERENCES users(id),
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS open_report ON reports(user_id, target_type, target_id) WHERE status='open';
    CREATE INDEX IF NOT EXISTS report_queue ON reports(status, created_at DESC);
    CREATE TABLE IF NOT EXISTS moderation_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT REFERENCES users(id),
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      before_status TEXT NOT NULL,
      after_status TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS moderation_history ON moderation_logs(created_at DESC);
  `);

  // openDatabase runs these additive migrations in the same transaction as the version update.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('contents') WHERE name='tool_info'").get()) {
    db.exec("ALTER TABLE contents ADD COLUMN tool_info TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(tool_info))");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('contents') WHERE name='budget_max'").get()) {
    db.exec(`
      ALTER TABLE contents ADD COLUMN budget_max INTEGER NOT NULL DEFAULT 0 CHECK(budget_max BETWEEN 0 AND 1000000000);
      UPDATE contents SET budget_max=budget WHERE type='requirement' AND budget>0;
    `);
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('notifications') WHERE name='kind'").get()) {
    db.exec("ALTER TABLE notifications ADD COLUMN kind TEXT NOT NULL DEFAULT 'activity'");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('comments') WHERE name='parent_id'").get()) {
    db.exec(`
      ALTER TABLE comments ADD COLUMN parent_id TEXT REFERENCES comments(id);
      ALTER TABLE comments ADD COLUMN root_id TEXT REFERENCES comments(id);
    `);
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('notifications') WHERE name='comment_id'").get()) {
    db.exec(`
      ALTER TABLE notifications ADD COLUMN comment_id TEXT REFERENCES comments(id);
      ALTER TABLE notifications ADD COLUMN actor_id TEXT REFERENCES users(id);
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS comment_mentions (
      comment_id TEXT NOT NULL REFERENCES comments(id),
      start_index INTEGER NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(comment_id, start_index)
    );
    CREATE INDEX IF NOT EXISTS comments_thread ON comments(content_id, root_id, created_at);
    CREATE INDEX IF NOT EXISTS comments_parent ON comments(parent_id);
    CREATE INDEX IF NOT EXISTS comments_author ON comments(author_id);
    CREATE INDEX IF NOT EXISTS comments_blocked ON comments(id) WHERE status!='published' OR deleted_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS disabled_accounts ON users(id) WHERE status!='active';

    -- Start only at excluded nodes. The outer content/thread query stays indexable even for deep trees.
    CREATE VIEW IF NOT EXISTS visible_comments AS
      WITH RECURSIVE blocked(id) AS (
        SELECT id FROM comments WHERE status!='published' OR deleted_at IS NOT NULL
        UNION
        SELECT id FROM comments WHERE author_id IN (SELECT id FROM users WHERE status!='active')
        UNION
        SELECT r.id FROM comments r JOIN blocked b ON r.parent_id=b.id
      )
      SELECT m.*,m.rowid AS seq FROM comments m
        JOIN contents c ON c.id=m.content_id
        JOIN users owner ON owner.id=c.author_id
      WHERE c.status='published' AND c.deleted_at IS NULL AND owner.status='active'
        AND m.id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL);
  `);
}

module.exports = { initCommunity };
