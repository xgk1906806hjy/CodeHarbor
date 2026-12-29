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
  if (!db.prepare("SELECT 1 FROM pragma_table_info('contents') WHERE name='budget_max'").get()) {
    db.exec(`
      ALTER TABLE contents ADD COLUMN budget_max INTEGER NOT NULL DEFAULT 0 CHECK(budget_max BETWEEN 0 AND 1000000000);
      UPDATE contents SET budget_max=budget WHERE type='requirement' AND budget>0;
    `);
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('notifications') WHERE name='kind'").get()) {
    db.exec("ALTER TABLE notifications ADD COLUMN kind TEXT NOT NULL DEFAULT 'activity'");
  }
}

module.exports = { initCommunity };
