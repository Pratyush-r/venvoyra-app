import { lazy } from 'react'
import { MapPin } from 'lucide-react'

export default {
  id: 'places',
  path: 'places',
  label: 'Places and scale',
  icon: MapPin,
  section: 'workspace',
  order: 37,
  page: lazy(() => import('./Places.jsx')),
}
