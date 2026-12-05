import json, requests, os, time
C = """New York|USA|40.754|-73.984|nyc
Tokyo|Japan|35.6905|139.693|tokyo
Barcelona|Spain|41.3915|2.164|barcelona
London|UK|51.507|-0.128|
Paris|France|48.857|2.352|
Berlin|Germany|52.52|13.405|
Madrid|Spain|40.417|-3.704|
Rome|Italy|41.903|12.496|
Athens|Greece|37.984|23.728|
Istanbul|Türkiye|41.008|28.978|
Moscow|Russia|55.756|37.617|
Stockholm|Sweden|59.329|18.069|
Oslo|Norway|59.914|10.752|
Lisbon|Portugal|38.722|-9.139|
Amsterdam|Netherlands|52.368|4.904|
Zurich|Switzerland|47.377|8.541|
Warsaw|Poland|52.23|21.012|
Cairo|Egypt|30.044|31.236|
Lagos|Nigeria|6.524|3.379|
Nairobi|Kenya|-1.286|36.817|
Addis Ababa|Ethiopia|9.03|38.74|
Kinshasa|DR Congo|-4.441|15.266|
Johannesburg|South Africa|-26.204|28.047|
Cape Town|South Africa|-33.925|18.424|
Casablanca|Morocco|33.573|-7.589|
Accra|Ghana|5.604|-0.187|
Dakar|Senegal|14.716|-17.467|
Khartoum|Sudan|15.5|32.56|
Dar es Salaam|Tanzania|-6.792|39.208|
Riyadh|Saudi Arabia|24.713|46.675|
Dubai|UAE|25.205|55.27|
Tehran|Iran|35.689|51.389|
Karachi|Pakistan|24.861|67.01|
Delhi|India|28.614|77.209|
Mumbai|India|19.076|72.878|
Bengaluru|India|12.972|77.595|
Dhaka|Bangladesh|23.81|90.413|
Kathmandu|Nepal|27.717|85.324|
Bangkok|Thailand|13.756|100.502|
Singapore|Singapore|1.352|103.82|
Jakarta|Indonesia|-6.208|106.846|
Manila|Philippines|14.6|120.984|
Ho Chi Minh City|Vietnam|10.823|106.63|
Hanoi|Vietnam|21.028|105.854|
Beijing|China|39.904|116.407|
Shanghai|China|31.23|121.474|
Shenzhen|China|22.543|114.058|
Chengdu|China|30.573|104.066|
Hong Kong|China|22.319|114.169|
Taipei|Taiwan|25.033|121.565|
Seoul|South Korea|37.567|126.978|
Osaka|Japan|34.694|135.502|
Sapporo|Japan|43.062|141.354|
Ulaanbaatar|Mongolia|47.886|106.906|
Sydney|Australia|-33.869|151.209|
Melbourne|Australia|-37.814|144.963|
Perth|Australia|-31.951|115.861|
Alice Springs|Australia|-23.698|133.881|
Auckland|New Zealand|-36.848|174.763|
Los Angeles|USA|34.052|-118.244|
San Francisco|USA|37.775|-122.419|
Seattle|USA|47.606|-122.332|
Phoenix|USA|33.448|-112.074|
Denver|USA|39.739|-104.99|
Chicago|USA|41.878|-87.63|
Houston|USA|29.76|-95.37|
Miami|USA|25.762|-80.192|
Toronto|Canada|43.653|-79.383|
Vancouver|Canada|49.283|-123.121|
Mexico City|Mexico|19.433|-99.133|
Havana|Cuba|23.113|-82.366|
Bogotá|Colombia|4.711|-74.072|
Lima|Peru|-12.046|-77.043|
Quito|Ecuador|-0.18|-78.468|
São Paulo|Brazil|-23.551|-46.633|
Rio de Janeiro|Brazil|-22.907|-43.173|
Buenos Aires|Argentina|-34.604|-58.382|
Santiago|Chile|-33.449|-70.669|
Antofagasta|Chile|-23.65|-70.4|
Reykjavík|Iceland|64.147|-21.942|
Honolulu|USA|21.307|-157.858|"""
rows = [l.split("|") for l in C.strip().splitlines()]
out = []
for i in range(0, len(rows), 20):
    ch = rows[i:i+20]
    url = ("https://archive-api.open-meteo.com/v1/archive?latitude=" + ",".join(r[2] for r in ch) +
           "&longitude=" + ",".join(r[3] for r in ch) + "&start_date=2025-01-01&end_date=2025-12-31&daily=shortwave_radiation_sum&timezone=GMT")
    for k in range(4):
        r = requests.get(url, timeout=120)
        if r.status_code == 200: break
        print(r.status_code, r.text[:200]); time.sleep(5)
    d = r.json(); d = d if isinstance(d, list) else [d]
    for row, dd in zip(ch, d):
        mj = [v for v in dd["daily"]["shortwave_radiation_sum"] if v is not None]  # MJ/m2/day
        ghi = sum(mj) / 3.6 * 365 / max(len(mj), 1)
        out.append(dict(name=row[0], country=row[1], lat=float(row[2]), lon=float(row[3]), ghi_kwh_m2=round(ghi),
                        pv_kwh_kwp=round(ghi * 1.12 * 0.8), twin=row[4] or None))
out.sort(key=lambda c: -c["ghi_kwh_m2"])
json.dump(out, open(os.path.join(os.path.dirname(__file__), "..", "data", "world.json"), "w"), indent=1)
print(len(out), out[0], out[-1])
