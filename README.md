# Spotter — Weather-Aware Truck Routing

Compares up to three truck routes by departure time, cargo weight, weather at each
checkpoint's estimated arrival time, the assessment's risk and load rules, and travel time.

| Part | Technology | Status |
|---|---|---|
| Backend | Django + Django REST Framework, no database | Implemented in [`backend/`](backend/) |
| Frontend | Next.js + TypeScript, MapLibre GL JS, OpenFreeMap | Not started ([`frontend/`](frontend/)) |
| Routing and geocoding | TomTom | |
| Weather | Open-Meteo | |

Planned hosting: Render (backend) and Vercel (frontend). Nothing is deployed yet.

## Documentation

- [Backend setup, commands and deployment](backend/README.md)
- [API contract](docs/backend/api-contract.md)
- [Architecture](docs/backend/architecture.md)
- [Testing and verification results](docs/backend/testing.md)
- [Known limitations](docs/backend/limitations.md)
- [Design decisions](docs/engineering/decisions/0001-backend-design.md)
- [Provider research](docs/research/providers.md)
- [Attribution and terms review](docs/research/attribution-and-terms.md)
