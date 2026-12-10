.PHONY: demo-build demo otel-demo otel-demo-down dev dev-infra dev-down reset-volumes db-migrate test lint smoke-test ci doctor

demo-build:
	bash scripts/demo-build.sh observable:demo-local

demo:
	docker run --rm --name observable-demo -p 127.0.0.1:8080:8080 -p 127.0.0.1:4317:4317 -p 127.0.0.1:4318:4318 -v observable-demo-data:/data observable:demo-local

otel-demo:
	bash scripts/run-otel-demo.sh

otel-demo-down:
	bash scripts/run-otel-demo.sh --down

dev:
	docker compose rm -sf postgres-setup clickhouse-setup
	docker compose up -d --build
	@echo "Stack ready. Run 'docker compose up smoke-test' to verify."

dev-infra:
	docker compose rm -sf postgres-setup clickhouse-setup iggy-setup zitadel-bootstrap
	docker compose up -d --wait clickhouse iggy postgres
	docker compose up -d zitadel-volume-init zitadel zitadel-bootstrap postgres-setup clickhouse-setup iggy-setup

dev-down:
	docker compose down

reset-volumes:
	bash scripts/reset-dev-volumes.sh

db-migrate:
	docker compose rm -sf postgres-setup clickhouse-setup
	docker compose up postgres-setup clickhouse-setup
	@echo "Migrations applied."

test:
	cargo test --workspace
	npm run typecheck --workspace=apps/frontend

lint:
	cargo fmt --check
	cargo clippy --all-targets -- -D warnings
	npm run lint --workspace=apps/frontend

smoke-test:
	docker compose up smoke-test --abort-on-container-exit

ci:
	bash scripts/ci.sh

doctor:
	bash scripts/doctor.sh
