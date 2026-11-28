# Notes service

The backend for the team notes app. It runs on `node:http` with no dependencies and keeps its
data in a folder on disk (`NOTES_DATA_DIR`, default `./data`).

```sh
npm start   # http://127.0.0.1:3100
npm test
```

## Endpoints

| Method and path | Result |
| --- | --- |
| `GET /health` | `200 { "ok": true, "service": "notes" }` |
| `GET /files` | `200 { "files": [{ "name", "size" }] }`, every uploaded file, sorted by name |
| `GET /files/:name` | the file as a download, or `404 not_found` |

Uploads are written to `<data>/uploads` by the sync worker, which is a separate process.

Errors always look like `{ "error": { "code": "snake_case_code", "message": "Human words." } }`.
Throw `HttpError` from a route; anything else becomes a logged `500 internal`.
