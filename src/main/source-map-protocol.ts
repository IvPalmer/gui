export interface MapRequest {
  scriptUrl: string
  line: number
  column: number
  /** Exact scheme://host[:port] origin approved for remote source-map fetching. */
  allowedOrigin?: string
}

export interface MappedPosition {
  source: string
  line: number
  column: number | undefined
}

/** Where Next's dev server gives the map of a script only it has (`?filename=`). */
export const NEXT_SOURCE_MAP = '/__nextjs_source-map'
