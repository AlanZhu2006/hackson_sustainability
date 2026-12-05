import json, os
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
w = json.load(open('data/world.json')); ids = {c['id'] for c in json.load(open('data/cities.json'))}
m = {'New York':'nyc','Tokyo':'tokyo','Barcelona':'barcelona','London':'london','Paris':'paris','Shanghai':'shanghai','Hong Kong':'hongkong',
     'Singapore':'singapore','Delhi':'delhi','Mexico City':'mexicocity','Chicago':'chicago','Dubai':'dubai','São Paulo':'saopaulo',
     'Sydney':'sydney','Cairo':'cairo','Lagos':'lagos','Nairobi':'nairobi'}
for c in w:
    t = m.get(c['name']); c['twin'] = t if t in ids else None
json.dump(w, open('data/world.json', 'w'), indent=1); print('twins', sum(bool(c['twin']) for c in w))
