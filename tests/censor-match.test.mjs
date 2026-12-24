// Matching India's film certificates to films (scripts/lib/censor-match.mjs): a wrong match would
// show a film as a Tamil dub that is none
import { describe, it, expect } from 'vitest'
import { certificateNames, parseCsv, provenDubs, readCertificate } from '../scripts/lib/censor-match.mjs'

const film = (id, title, language, year, runtime, extra = {}) => ({ id, title, original_title: title, language, year, runtime, ...extra })
const cert = (number, name, language, date, length) => readCertificate({ 'Certificate No': number, 'Movie Name': name, 'Movie Language': language, 'Certificate Date': date, 'Certified Length': length })
const AAVESHAM = film(1, 'Aavesham', 'ml', 2024, 156)
const TAMIL = cert('VIL/2/17/2024-THI', 'AAVESHAM', 'Tamil', '20-JUN-24 00:00:00', '158.25 Mts')
const OWN = cert('DIL/2/60/2024-THI', '"AAVESHAM"', 'Malayalam', '05-APR-24 00:00:00', '158.10 Mts')
const ids = (films, certificates) => provenDubs(films, certificates).map((one) => one.id)

describe('the certificates file', () => {
  it('is read with commas, quotes and line breaks inside a field', async () => {
    const rows = []
    const chunks = ['No,Name\r\n1,"A, B"\r\n2,"say ""hi""', '\nthere"\n3,', 'last']
    for await (const row of parseCsv(chunks)) rows.push(row)
    expect(rows).toEqual([{ No: '1', Name: 'A, B' }, { No: '2', Name: 'say "hi"\nthere' }, { No: '3', Name: 'last' }])
  })

  it('gives the year, the minutes and the language of a film, and nothing for the rest', () => {
    expect(TAMIL).toEqual({ number: 'VIL/2/17/2024-THI', name: 'AAVESHAM', language: 'ta', year: 2024, minutes: 158.25, dubbed: false })
    expect(cert('DIL-1-150-2014-MUM', 'HAPPY NEW YEAR DUBBED VERSION', 'Tamil', '18-OCT-14 00:00:00', '179.5')).toMatchObject({ name: 'HAPPYNEWYEAR', dubbed: true })
    expect(cert('VIL/1/1/1999-CHE', 'SOMETHING', 'Hindi', '01-JAN-99 00:00:00', '120')).toMatchObject({ language: 'hi', year: 1999 })
    // a short film or trailer, a film from abroad, another language, no date
    expect(cert('DIS/1/1/2024-CHE', 'AAVESHAM', 'Tamil', '20-JUN-24 00:00:00', '2.30 Mts')).toBeNull()
    expect(cert('DIL/1/1/2024-CHE', 'AAVESHAM TRAILER', 'Tamil', '20-JUN-24 00:00:00', '158')).toBeNull()
    expect(cert('VFL/1/1/2024-MUM', 'THE ROCK', 'Tamil', '20-JUN-24 00:00:00', '136')).toBeNull()
    expect(cert('VIL/1/1/2024-MUM', 'AAVESHAM', 'Bhojpuri', '20-JUN-24 00:00:00', '158')).toBeNull()
    expect(cert('VIL/1/1/2024-MUM', 'AAVESHAM', 'Tamil', '', '158')).toBeNull()
  })

  it('names in another script match nothing', () => {
    expect(certificateNames({ title: 'Eega', original_title: 'ఈగ' })).toEqual(['EEGA'])
    expect(certificateNames({ title: 'ఈగ', original_title: 'ఈగ' })).toEqual([])
    // not "100", all that is left of it in capitals and digits
    expect(certificateNames({ title: '100 Days of Love', original_title: '100 ഡേയ്സ് ഓഫ് ലവ്' })).toEqual(['100DAYSOFLOVE'])
    expect(certificateNames({ title: 'The Family Man & Co.', original_title: 'Café' })).toEqual(['FAMILYMANANDCO', 'CAFE'])
  })
})

describe('a Tamil certificate proves the dub of a film', () => {
  it('with a certificate of the same film in its own language', () => {
    expect(provenDubs([AAVESHAM], [TAMIL, OWN])).toEqual([{ id: 1, title: 'Aavesham', year: 2024, certificate: 'VIL/2/17/2024-THI' }])
  })

  it('not when another length, or a time before the film, says it is another film', () => {
    expect(ids([{ ...AAVESHAM, runtime: 130 }], [TAMIL, OWN])).toEqual([])
    expect(ids([{ ...AAVESHAM, year: 2026 }], [TAMIL, OWN])).toEqual([])
    expect(ids([{ ...AAVESHAM, runtime: 0 }], [TAMIL, OWN])).toEqual([])
  })

  it('not when there is a Tamil film of that name, unless the certificate says dubbed', () => {
    const namesake = film(2, 'Aavesham', 'ta', 2019, 120)
    expect(ids([AAVESHAM, namesake], [TAMIL, OWN])).toEqual([])
    const dubbed = cert('VIL/2/17/2024-THI', 'AAVESHAM (DUBBED FROM MALAYALAM)', 'Tamil', '20-JUN-24 00:00:00', '158')
    expect(ids([AAVESHAM, namesake], [dubbed, OWN])).toEqual([1])
  })

  it('without one in its own language only when the length is the same and the name is the only one', () => {
    const near = { ...AAVESHAM, runtime: 156 }
    const exact = { ...AAVESHAM, runtime: 158 }
    expect(ids([near], [TAMIL])).toEqual([1])
    expect(ids([{ ...AAVESHAM, runtime: 150 }], [TAMIL])).toEqual([])
    // Yuva (Hindi, 2004) is not the Yuva (Kannada, 2024) dubbed into Tamil in 2024
    expect(ids([exact, film(3, 'Aavesham', 'te', 1994, 140)], [TAMIL])).toEqual([])
  })

  it('goes to the film whose own certificate fits, never to two', () => {
    const older = film(4, 'Aavesham', 'te', 2010, 157)
    expect(ids([older, AAVESHAM], [TAMIL, OWN])).toEqual([1])
    const olderOwn = cert('DIL/2/60/2010-HYD', 'AAVESHAM', 'Telugu', '05-APR-10 00:00:00', '158')
    expect(ids([older, AAVESHAM], [TAMIL, OWN, olderOwn])).toEqual([])
  })
})
