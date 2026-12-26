// Get access to credentials
require('dotenv').config()

const pug = require('pug')
const R = require('ramda')
const fs = require('fs')

// Hardcover GraphQL API
// https://docs.hardcover.app/api/getting-started/
const hardcoverUrl = 'https://api.hardcover.app/v1/graphql'
const hardcoverToken = process.env.HARDCOVER_TOKEN
const READ_STATUS_ID = 3 // 1: want to read, 2: currently reading, 3: read
const resultsPerPage = 100

const yearMonthDay = (date) => {
  const year = date.getFullYear()
  const month = (date.getMonth() + 1).toString().padStart(2, '0')
  const day = date.getDate()

  return `${year}-${month}-${day}`
}

const booksQuery = `
  query ReadBooks($status: Int!, $limit: Int!, $offset: Int!) {
    me {
      user_books(
        where: { status_id: { _eq: $status } }
        order_by: [{ last_read_date: desc_nulls_last }, { id: desc }]
        limit: $limit
        offset: $offset
      ) {
        rating
        last_read_date
        date_added
        book {
          id
          title
          slug
          contributions(where: { contribution: { _in: ["Author", "Writer", "Editor"] } }) {
            contribution
            author { name }
          }
        }
        edition { isbn_13 isbn_10 }
      }
    }
  }
`

const hardcover = async (query, variables) => {
  const res = await fetch(hardcoverUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${hardcoverToken}`,
      'User-Agent': 'bookshelf (+https://github.com/gnclmorais/bookshelf)'
    },
    body: JSON.stringify({ query, variables })
  })

  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Hardcover responded ${res.status}: ${text.slice(0, 500)}`)
  }

  const body = JSON.parse(text)
  if (body.errors || body.error) {
    throw new Error(`Hardcover error: ${JSON.stringify(body.errors || body)}`)
  }

  return body.data
}

const fetchReadBooks = async () => {
  let books = []
  let page

  for (let offset = 0; ; offset += resultsPerPage) {
    const data = await hardcover(booksQuery, {
      status: READ_STATUS_ID,
      limit: resultsPerPage,
      offset
    })
    page = data.me[0].user_books
    books = books.concat(page)
    console.log(`Fetched ${books.length} books so far`)

    if (page.length < resultsPerPage) return books
  }
}

;(async () => {
  try {
    if (!hardcoverToken) throw new Error('HARDCOVER_TOKEN is not set')

    const books = await fetchReadBooks()

    // relevant book structure:
    const bookDigest = (userBook) => {
      const { book, edition } = userBook
      const date = userBook.last_read_date || userBook.date_added
      const yearRead = date ? Number(date.slice(0, 4)) : null

      // Anthologies may only list an editor; credit editors only in that case
      const [editors, writers] = R.partition(
        c => c.contribution === 'Editor',
        book.contributions
      )
      const credited = writers.length ? writers : editors

      return ({
        id: book.id,
        isbn: edition ? (edition.isbn_13 || edition.isbn_10) : null,
        title: book.title,
        title_without_series: book.title,
        link: `https://hardcover.app/books/${book.slug}`,
        // Hardcover allows half stars (e.g. 4.5); the page highlights 5s
        rating: userBook.rating ? String(userBook.rating) : '0',
        authors: R.uniq(credited.map(c => c.author.name)),
        edited: !writers.length && editors.length > 0,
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

    fs.writeFileSync('index.html', html)
    console.log('The file was saved!')
  } catch (err) {
    console.log('Error:', err)
    process.exitCode = 1
  }
})()
