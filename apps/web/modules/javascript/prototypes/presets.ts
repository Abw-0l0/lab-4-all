import type { Preset } from "../event-loop/presets";

export const PRESETS: Preset[] = [
  {
    name: "Object.create makes a link",
    code: `const animal = {
  legs: 4,
  walk() {
    return "on " + this.legs + " legs";
  },
};

const cat = Object.create(animal);
cat.sound = "meow";

console.log(cat.sound);
console.log(cat.walk());
console.log(cat.fly);`,
  },
  {
    name: "Constructor function",
    code: `function Dog(name) {
  this.name = name;
}
Dog.prototype.bark = function bark() {
  return this.name + " says woof";
};

const rex = new Dog("Rex");
const fido = new Dog("Fido");

console.log(rex.bark());
console.log(rex.bark === fido.bark);`,
  },
  {
    name: "A class is the same thing",
    code: `class Dog {
  constructor(name) {
    this.name = name;
  }
  bark() {
    return this.name + " says woof";
  }
}

const rex = new Dog("Rex");

const proto = Object.getPrototypeOf(rex);
console.log(proto === Dog.prototype);
console.log(rex.bark());
console.log(typeof Dog);`,
  },
  {
    name: "Shadowing: own property wins",
    code: `const defaults = { theme: "light" };
const settings = Object.create(defaults);

console.log(settings.theme);

settings.theme = "dark";
console.log(settings.theme);
console.log(defaults.theme);

delete settings.theme;
console.log(settings.theme);`,
  },
  {
    name: "extends and super",
    code: `class Animal {
  constructor(name) {
    this.name = name;
  }
  speak() {
    return this.name + " makes a sound";
  }
}

class Dog extends Animal {
  speak() {
    return super.speak() + ": woof";
  }
}

const rex = new Dog("Rex");
console.log(rex.speak());`,
  },
  {
    name: "instanceof walks the chain",
    code: `class Animal {}
class Dog extends Animal {}
class Car {}

const rex = new Dog();

console.log(rex instanceof Dog);
console.log(rex instanceof Animal);
console.log(rex instanceof Car);`,
  },
  {
    name: "Where array methods come from",
    code: `const list = [3, 1, 2];

console.log(list.join("-"));
console.log(list.hasOwnProperty("join"));

// one line, and every array can do it
Array.prototype.last = function last() {
  return this[this.length - 1];
};
console.log(list.last());
console.log([7, 8].last());`,
  },
  {
    name: "The shared array bug",
    code: `function Team(name) {
  this.name = name;
}
Team.prototype.members = [];

const red = new Team("Red");
const blue = new Team("Blue");

// push changes the one shared array
red.members.push("Ada");
console.log(blue.members.length);

// = creates an own property on blue
blue.members = ["Bob"];
console.log(red.members.length);
console.log(blue.members[0]);`,
  },
];
