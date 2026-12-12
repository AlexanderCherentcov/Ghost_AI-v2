-- Раздел «Сообщения» на сайте: курсор прочтения и лента новостей/техработ.

CREATE TABLE "InboxCursor" (
    "userId"        TEXT NOT NULL,
    "supportReadAt" TIMESTAMP(3),
    "newsReadAt"    TIMESTAMP(3),

    CONSTRAINT "InboxCursor_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "SiteNotice" (
    "id"        TEXT NOT NULL,
    "kind"      TEXT NOT NULL,
    "title"     TEXT NOT NULL,
    "body"      TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SiteNotice_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SiteNotice_createdAt_idx" ON "SiteNotice"("createdAt");

ALTER TABLE "InboxCursor" ADD CONSTRAINT "InboxCursor_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
