FROM nousresearch/hermes-agent:v0.22.7

COPY docker/explorer/configure-profile.py /opt/hermes/configure-explorer-profile.py
COPY docker/hermes/healthcheck.py /opt/hermes/demo-healthcheck.py
COPY docker/hermes/demo_codex_luna.py /opt/hermes/demo_codex_luna.py
COPY docker/hermes/demo_skill_scope.py /opt/hermes/demo_skill_scope.py
COPY docker/explorer/collaboration-tool.py /opt/demo-explorer/collaboration-tool.py
COPY docker/explorer/bind-collaboration-turn.py /opt/demo-explorer/bind-collaboration-turn.py
# The pinned gateway handler supplies a keyword absent from its skills catalog.
RUN mkdir -p /opt/hermes/demo-empty-bundled-plugins \
    && sed -i 's/skip_disabled=False, include_editorial=True/skip_disabled=False/' /opt/hermes/gateway/platforms/api_server.py \
    && /opt/hermes/.venv/bin/python /opt/demo-explorer/bind-collaboration-turn.py

ENV API_SERVER_ENABLED=true \
    API_SERVER_HOST=0.0.0.0 \
    API_SERVER_PORT=8642 \
    HERMES_DASHBOARD=0 \
    HERMES_BUNDLED_PLUGINS=/opt/hermes/demo-empty-bundled-plugins \
    HERMES_BUNDLED_SKILLS=/opt/hermes/demo-empty-bundled-plugins \
    HERMES_DISABLE_LAZY_INSTALLS=1 \
    NO_PROXY=127.0.0.1,localhost \
    no_proxy=127.0.0.1,localhost

EXPOSE 8642
HEALTHCHECK --interval=3s --timeout=3s --start-period=20s --retries=20 \
    CMD ["/opt/hermes/.venv/bin/python", "/opt/hermes/demo-healthcheck.py"]
ENTRYPOINT ["/opt/hermes/.venv/bin/python", "/opt/hermes/configure-explorer-profile.py"]
CMD ["gateway", "run"]
