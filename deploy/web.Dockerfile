# Web image: phục vụ bản build Flutter Web (frontend/build/web) bằng nginx không chạy root.
# Build trước: (cd frontend && flutter build web --release --no-web-resources-cdn)
FROM nginx:1.27-alpine
RUN rm /etc/nginx/conf.d/default.conf \
 && sed -i 's#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf \
 && chown -R nginx:nginx /var/cache/nginx /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/conf.d/vbp360.conf
COPY --chown=nginx:nginx frontend/build/web /usr/share/nginx/html
USER nginx
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
