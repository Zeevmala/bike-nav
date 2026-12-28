import { lazy, Suspense } from 'react'
import MapView from './map/MapView.tsx'
import TripPanel from './map/TripPanel.tsx'
import RideButton from './ride/RideButton.tsx'
import { useRide } from './state/ride.ts'

// The ride brings three.js; it is loaded only when a ride opens, so the map's first load is unchanged.
const RideView = lazy(() => import('./ride/RideView.tsx'))

export default function App() {
  const riding = useRide((s) => s.open)
  return (
    <>
      <MapView />
      <TripPanel />
      {!riding && <RideButton />}
      {riding && (
        <Suspense fallback={<div className="ride-loading ride-loading-solo">טוען את הרכיבה…</div>}>
          <RideView />
        </Suspense>
      )}
    </>
  )
}
