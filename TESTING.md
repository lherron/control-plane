# Testing Documentation

This file contains testing information for the Rex project.

Run tests with `npm run test` from the project root.

See the `tests/` directory for integration test examples.

## Test Categories

- **Unit tests**: Located in individual package directories
- **Integration tests**: Located in `tests/integration/`
- **E2E tests**: Located in `tests/e2e-*.ts`

## Running Specific Tests

```bash
node --test tests/integration/hooks-bin.test.js
```

## Test Fixtures

Test fixtures are located in `tests/fixtures/` and include:

- `transcript-with-code.jsonl` - Sample transcript with code blocks
- `render-frame-with-code.json` - Render frame test data
- `stop-hook-payload.json` - Hook payload examples

## Environment Variables for Testing

| Variable | Purpose |
|----------|---------|
| `REX_TOKEN` | Auth token (use `dev` for local testing) |
| `REX_CP_URL` | Control plane URL |
| `REX_STATE_DIR` | State directory path |

## Additional Notes

- Tests should be run in isolation when possible
- Mock external dependencies for unit tests
- Use real services for E2E tests only

## Debugging Failed Tests

1. Check the test output for stack traces
2. Review relevant log files in `~/.rex/logs/`
3. Use `DEBUG=rex:*` environment variable for verbose output

## Coverage Reports

Generate coverage reports with:

```bash
npm run test -- --coverage
```

Reports are output to `coverage/` directory in HTML and JSON formats.

## Writing New Tests

When adding new tests:

1. Place unit tests alongside the code in `__tests__/` directories
2. Use descriptive test names that explain the expected behavior
3. Follow the Arrange-Act-Assert pattern
4. Clean up any resources created during test execution

## Mocking Strategies

| Approach | Use Case |
|----------|----------|
| Jest mocks | Unit testing with dependency injection |
| MSW | HTTP request interception for API tests |
| Test containers | Database and service isolation |
| Stubs | Simple return value replacements |
