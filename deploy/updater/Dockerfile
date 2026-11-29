FROM alpine:3.20
RUN apk add --no-cache docker-cli docker-cli-compose curl jq
COPY update.sh /usr/local/bin/update.sh
CMD ["/usr/local/bin/update.sh"]
