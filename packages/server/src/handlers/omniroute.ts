import { OmniRoute } from "@opencode/core/omniroute"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Effect } from "effect"
import type { HttpServerRequest } from "effect/http"
import { locationErrors, requestRef } from "../location"

export const makeOmniRoute = Effect.gen(function* () {
  const locations = yield* LocationServiceMap.Service

  const atRequest = <A, E>(
    request: HttpServerRequest.HttpServerRequest,
    run: (service: OmniRoute.Interface) => Effect.Effect<A, E>,
  ) =>
    Effect.flatMap(OmniRoute.Service, run).pipe(
      Effect.provide(locations.get(requestRef(request))),
      locationErrors,
    )

  return {
    status: Effect.fn("OmniRouteHandler.status")(function* (request: HttpServerRequest.HttpServerRequest) {
      return { data: yield* atRequest(request, (service) => service.status()) }
    }),
    refresh: Effect.fn("OmniRouteHandler.refresh")(function* (
      request: HttpServerRequest.HttpServerRequest,
      payload: OmniRoute.RefreshInput,
    ) {
      const result = yield* atRequest(request, (service) => service.refresh(payload))
      return {
        data: {
          ok: result.ok,
          baseURL: result.baseURL,
          modelCount: result.modelCount,
          models: result.models.map((item) => ({
            id: item.id,
            ...(item.name !== undefined ? { name: item.name } : {}),
            ...(item.owned_by !== undefined ? { owned_by: item.owned_by } : {}),
          })),
          ...(result.error !== undefined ? { error: result.error } : {}),
        },
      }
    }),
  }
})
