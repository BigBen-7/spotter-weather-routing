# Spotter — Weather-Aware Truck Routing

Compares up to three truck routes by departure time, cargo weight, weather at each
checkpoint's estimated arrival time, the assessment's risk and load rules, and travel time.

| Part | Technology | Status |
|---|---|---|
| Backend | Django + Django REST Framework, no database | Implemented in [`backend/`](backend/) |
| Frontend | Next.js + TypeScript, MapLibre GL JS, OpenFreeMap | Implemented in [`frontend/`](frontend/) |
| Routing and geocoding | TomTom | |
| Weather | Open-Meteo | |

The backend runs on Render at `https://spotter-api-u91z.onrender.com`. The frontend is not
deployed: publication on Vercel waits on a review of
[TomTom's terms](docs/research/attribution-and-terms.md).

## Documentation

- [Backend setup, commands and deployment](backend/README.md)
- [Frontend setup, tests and Vercel guide](frontend/README.md)
- [API contract](docs/backend/api-contract.md)
- [Architecture](docs/backend/architecture.md)
- [Testing and verification results](docs/backend/testing.md)
- [Known limitations](docs/backend/limitations.md)
- [Backend design decisions](docs/engineering/decisions/0001-backend-design.md)
- [Frontend design decisions](docs/engineering/decisions/0002-frontend-design.md)
- [Provider research](docs/research/providers.md)
- [Attribution and terms review](docs/research/attribution-and-terms.md)
