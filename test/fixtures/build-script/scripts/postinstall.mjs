import fs from 'node:fs'
fs.writeFileSync('postinstall-ran.txt', 'ran\n', 'utf8')
