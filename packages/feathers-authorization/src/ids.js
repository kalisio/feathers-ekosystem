import { is } from '@kalisio/common-core/predicates'
import { cast } from '@kalisio/common-core/utilities'

// Same definition as the conditions matcher of common-authorization, which evaluates the rules
export const isObjectId = value => !is.plainObject(value) && value?._bsontype === 'ObjectId' && is.function(value.toHexString)
// Ids may be strings, numbers or ObjectIds
export const isId = value => is.nonEmptyString(value) || is.number(value) || isObjectId(value)
export const toIdString = value => cast.string(value) ?? (isObjectId(value) ? value.toHexString() : undefined)
export const sameId = (left, right) => is.defined(toIdString(left)) && toIdString(left) === toIdString(right)
