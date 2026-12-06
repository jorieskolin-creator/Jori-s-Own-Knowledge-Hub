'use strict';

// Messages for input errors describe fixed rules and never include input values.
class RequestInputError extends RangeError {
 constructor(reason,message){
  super(message);
  this.reason=reason;
 }
}

class SourceAccessError extends Error {}

class EvidenceLimitError extends RangeError {
 constructor(code,message){
  super(message);
  this.code=code;
 }
}

module.exports={RequestInputError,SourceAccessError,EvidenceLimitError};
