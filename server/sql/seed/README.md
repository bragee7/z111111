# Tamil Nadu police-station seed

`tn_stations.json` is the ERSS / SOS_MEAP export that ships inside the mobile app
(`Zelda_Dynamic_voice/zelda1/mobile/assets/tn_stations.json.gz`), normalised for
bulk import into the `police_stations` table.

```
{ "version": 1, "count": 1317, "stations": [ { id, name, district, city, address, phone, lat, lng, geocode?, geocodeLabel? } ] }
```

- 1,317 stations across 46 districts.
- 1,217 rows carry true ERSS coordinates (`geocode` absent).
- 100 rows arrived with `lat:null, lng:null` and were filled in four passes; the
  `geocode` field records which one:
  - `osm` — real OpenStreetMap `amenity=police` node inside the city bbox (13)
  - `exact` / `loose` — Photon / Nominatim locality match (10)
  - `approximate` — district/city centroid + deterministic golden-angle offset (~54)
  - `centroid-fixed` — first-pass match was 25–480 km off and was snapped back (23)

Every geocoded row is validated against its district reference centre (30 km for
`* City` commissionerate units, 60 km for full districts). Current outliers: 0.

## Import

`POST /api/admin/police-stations/import` takes at most 5,000 rows and the server's
JSON parser rejects bodies above ~100 KB, so send it in batches:

```bash
# 6 batches of 250 rows; re-running is safe (upsert on station_code)
node -e '
const fs=require("fs");
const doc=JSON.parse(fs.readFileSync("server/sql/seed/tn_stations.json","utf8"));
const rows=doc.stations.map(s=>({
  stationName:s.name, stationCode:`TN-${s.id}`, district:s.district,
  address:s.address||`${s.name}, ${s.district}, Tamil Nadu, India`,
  latitude:s.lat, longitude:s.lng,
  contactNumber:s.phone||null, erssStationId:String(s.id),
  email:`tn${s.id}@guardian.com`,
}));
(async()=>{
  const {token}=await (await fetch(process.env.API+"/api/auth/login",{method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({email:process.env.ADMIN_EMAIL,password:process.env.ADMIN_PASSWORD})})).json();
  for(let i=0;i<rows.length;i+=250){
    const res=await fetch(process.env.API+"/api/admin/police-stations/import",{method:"POST",
      headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},
      body:JSON.stringify({stations:rows.slice(i,i+250),password:"Station@2026"})});
    console.log(i, res.status, await res.text());
  }
})();'
```

Set `API`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` in the environment. Every imported
station gets the shared password `Station@2026`; reset individually with
`POST /api/admin/police-stations/:id/reset-password`.

Re-importing is the supported way to refresh coordinates — the upsert updates
`station_name, district, address, latitude, longitude, contact_number, email,
erss_station_id, updated_at` and never touches an existing `password_hash`.

`email` is the station's guardian id (`tn<erssId>@guardian.com`), so a re-import
with a new domain is how the station login domain is migrated. The password is
carried separately and is only set when a row is first inserted.
