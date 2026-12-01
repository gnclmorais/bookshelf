// Get access to credentials
require('dotenv').config()

const superagent = require('superagent')
const parser = require('xml2json')
const pug = require('pug')
const R = require('ramda')
const fs = require('fs')

// Decode HTML entities
const decodeHtmlEntities = (str) => {
  if (typeof str !== 'string') return str
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (match, dec) => String.fromCharCode(dec))
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) => String.fromCharCode(parseInt(hex, 16)))
}

// Recursively decode HTML entities in an object
const decodeObject = (obj) => {
  if (typeof obj === 'string') {
    return decodeHtmlEntities(obj)
  } else if (Array.isArray(obj)) {
    return obj.map(decodeObject)
  } else if (typeof obj === 'object' && obj !== null) {
    const decoded = {}
    for (const key in obj) {
      decoded[key] = decodeObject(obj[key])
    }
    return decoded
  }
  return obj
}

// 'Get the books on a members shelf'
// https://goodreads.com/api/index#reviews.list

const yearMonthDay = (date) => {
  const year = date.getFullYear()
  const month = (date.getMonth() + 1).toString().padStart(2, '0')
  const day = date.getDate()

  return `${year}-${month}-${day}`
}

const goodreadsKey = process.env.GOODREADS_KEY
const goodreadsUser = process.env.GOODREADS_USER
const goodreadsShelf = process.env.GOODREADS_SHELF
const goodreadsUrlShelf = 'https://www.goodreads.com/review/list'

;(async () => {
  try {
    let currentPage = 1
    const resultsPerPage = 100 // default 20, can go up to 100

    let res, body, response, shelf
    let books = []
    let end, total

    do {
      res = await superagent.get(goodreadsUrlShelf).query({
        key: goodreadsKey,
        id: goodreadsUser,
        shelf: goodreadsShelf,
        v: 2,
        page: currentPage,
        per_page: resultsPerPage
      })
        .accept('xml')
        // CloudFront rejects superagent's default User-Agent with a 403
        .set('User-Agent', 'Mozilla/5.0 (compatible; bookshelf; +https://github.com/gnclmorais/bookshelf)')

      body = JSON.parse(parser.toJson(res.body.toString('utf8')))
      body = decodeObject(body)
      response = body.GoodreadsResponse

      shelf = response.reviews
      books = books.concat(shelf.review)

      ;({ end, total } = shelf)
      currentPage += 1
      console.log(`end: ${end}, total: ${total}`)

      // `end` and `total` are strings, so cast them we must
    } while (Number(end) < Number(total))

    const getName = R.pluck('name')
    const getAuthorsNames = R.compose(R.values, getName)

    const validIsbnOrNothing = maybeIsbn => {
      return isNaN(Number(maybeIsbn)) ? null : maybeIsbn
    }

    // relevant book structure:
    const bookDigest = (bookObj) => {
      const book = bookObj.book
      const findDate = R.ifElse(
        R.compose(R.is(String), R.prop('read_at')),
        R.prop('read_at'),
        R.prop('date_added')
      )
      const date = findDate(bookObj)
      const yearRead = date ? Number(date.slice(-4)) : null

      return ({
        id: book.id.$t,
        isbn: validIsbnOrNothing(book.isbn),
        title: book.title,
        title_without_series: book.title_without_series,
        image_url: book.image_url,
        link: book.link,
        rating: bookObj.rating,
        authors: getAuthorsNames(book.authors),
        year: yearRead
      })
    }

    // [{ year: 2001, … }, { year: 2000, … }, …]
    const booksDigest = R.map(bookDigest, books)

    // { 2000: [{ year: 2000, … }, …], 2001: [{ year: 2001, … }, …], … }
    const booksByYear = R.groupBy(R.prop('year'))(booksDigest)

    // [[2000: [{ year: 2000, … }, …]], [2001: [{ year: 2001, … }, …]], …]
    const booksInArray = R.toPairs(booksByYear)

    // [[2001: [{ year: 2001, … }, …]], [2000: [{ year: 2000, … }, …]], …]
    // Yes, this is still an array and not an object, because of key order
    const sortedFromNewestToOldest = R.sort(R.descend(R.prop(0)))
    const sortedBooks = sortedFromNewestToOldest(booksInArray)

    console.log(`Digest composed of ${booksDigest.length} books`)

    const html = pug.renderFile('views/index.pug', {
      // variables
      booksPerYear: sortedBooks,
      timestamp: yearMonthDay(new Date()),
      // pug config
      self: true,
      pretty: true
    })

    fs.writeFile('index.html', html, function (err) {
      if (err) return console.log(err)

      console.log('The file was saved!')
    })
  } catch (err) {
    console.log('Error:', err)
    process.exitCode = 1
  }
})()
