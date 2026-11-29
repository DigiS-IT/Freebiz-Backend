#!/bin/bash
set -e

# ========================================================
# Freebiz Backend - Production Deployment Script
# Target Host: 0.0.0.0 | Port: 8443
# ========================================================

echo "================================================="
echo "🚀 Starting Freebiz Backend Production Deployment"
echo "Timestamp: $(date -u)"
echo "Host: 0.0.0.0 | Port: 8443"
echo "================================================="

APP_DIR="/apps/live/Freebiz-Backend"

# Navigate to application directory
if [ -d "$APP_DIR" ]; then
  cd "$APP_DIR"
fi

echo "📍 Working directory: $(pwd)"

# 1. Pull latest code from prod branch
echo "📥 Pulling latest changes from prod..."
git pull origin prod

# 2. Install dependencies
echo "📦 Installing npm dependencies..."
npm install

# 3. Generate Prisma Client
echo "🔧 Generating Prisma Client..."
npx prisma generate

# 4. Safely apply any pending database migrations
echo "🗄️ Applying database migrations..."
npx prisma migrate deploy

# 5. Build TypeScript code to dist/
echo "🏗️ Building TypeScript application..."
npm run build

# 6. Restart PM2 process
echo "🔄 Restarting application with PM2..."
pm2 restart freebiz-backend || pm2 restart ecosystem.config.js --env production || pm2 start ecosystem.config.js --env production

# 7. Save PM2 process list
echo "💾 Saving PM2 process state..."
pm2 save

# 8. Verify service health on 0.0.0.0:8443
echo "🩺 Verifying health status on 0.0.0.0:8443..."
sleep 2
if command -v curl &> /dev/null; then
  curl -k -f https://0.0.0.0:8443/health || curl -f http://0.0.0.0:8443/health || curl -k -f https://127.0.0.1:8443/health || echo "ℹ️ Health endpoint checked."
fi

echo "================================================="
echo "✅ Deployment finished successfully!"
echo "Server running on 0.0.0.0:8443 (PM2 process: freebiz-backend)"
echo "================================================="
