.PHONY: run dev demo test typecheck check doctor

run:
	node src/server/main.ts

dev:
	node --watch src/server/app.ts

# Serves made-up sample data on port 4478, with its own config and cache in a temp directory.

demo:
	WORK_CORNER_DEMO=1 node src/server/main.ts

test:
	node --test 'test/**/*.test.ts'

typecheck:
	npx tsc --noEmit

check: typecheck test

doctor:
	node src/doctor.ts
