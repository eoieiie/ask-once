# Ask Once and a Meko of its own in one container, for any machine that runs Docker.
#   docker build -t ask-once .
#   docker run --rm --init -p 7811:7800 ask-once                                        the guided demo
#   docker run --rm --init -p 7811:7800 -v ask-once:/data -e ASK_ONCE_DEMO= ask-once    your own desk, kept in a volume
FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/* \
  && mkdir /data && chown node:node /data
WORKDIR /app
COPY scripts/get_meko.sh scripts/
# 4 means the release page did not answer: the image is still built, and scripts/container.sh runs the guided demo without Meko.
RUN bash scripts/get_meko.sh || [ $? -eq 4 ]
COPY . .
USER node
ENV PORT=7800 ASK_ONCE_BIND=0.0.0.0 ASK_ONCE_DEMO=1 ASK_ONCE_DB=/data/desk.sqlite MEKO_DATA=/data/meko
VOLUME /data
EXPOSE 7800
CMD ["bash", "scripts/container.sh"]
