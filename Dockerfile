FROM node:20-bookworm-slim

# Multi-runtime executor image (best-effort). Actual support is reported by /capabilities.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git bash \
    python3 python3-pip python3-venv \
    build-essential gcc g++ make cmake \
    default-jdk \
    golang-go \
    rustc cargo \
    php-cli composer \
    ruby-full \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .

ENV NODE_ENV=production
# EXECUTOR_MODE is auto-detected by hostname in code (local=both, executers1/2/3=executor).
# Do not hardcode here so the same image can run all 4 services.
EXPOSE 4000

CMD ["npm", "start"]
