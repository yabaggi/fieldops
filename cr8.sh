# Step 1: create tables only
npx wrangler d1 execute fieldops-db --remote --command "PRAGMA journal_mode=WAL;"

# Step 2: run the file with --local first to verify syntax
npx wrangler d1 execute fieldops-db --local --file=migrations/schema.sql

# Step 3: try remote again
npx wrangler d1 execute fieldops-db --file=migrations/schema.sql
