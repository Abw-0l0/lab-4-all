import type { Preset } from "../event-loop/presets";

export const PRESETS: Preset[] = [
  {
    name: "One function, two objects",
    code: `function greet() {
  console.log("Hi, I am " + this.nick);
}

const ada = { nick: "Ada", greet };
const bob = { nick: "Bob", greet };

// same function, another object before the dot
ada.greet();
bob.greet();`,
  },
  {
    name: "Losing this",
    code: `const player = {
  song: "Imagine",
  play() {
    console.log("Playing " + this.song);
  },
};

player.play();

// copies only the function, not the player
const play = player.play;
play();`,
  },
  {
    name: "setTimeout and the lost this",
    code: `const timer = {
  label: "tea",
  ring() {
    console.log(this.label + " is ready");
  },
};

// 1. passes only the function
setTimeout(timer.ring, 0);

// 2. the arrow calls it with a dot
setTimeout(() => timer.ring(), 0);

// 3. bind makes a copy with this locked
setTimeout(timer.ring.bind(timer), 0);`,
  },
  {
    name: "call, apply and bind",
    code: `function order(drink, size) {
  console.log(this.who, drink, size);
}
const ada = { who: "Ada" };
const bob = { who: "Bob" };

order.call(ada, "tea", "small");
order.apply(bob, ["coffee", "large"]);

const forAda = order.bind(ada);
forAda("milk", "small");

// already bound: call cannot change it
forAda.call(bob, "water", "large");`,
  },
  {
    name: "Arrow vs function in a method",
    code: `const team = {
  title: "Red",
  show() {
    const arrow = () => {
      console.log("arrow:", this.title);
    };
    function plain() {
      console.log("function:", this.title);
    }
    arrow();
    plain();
  },
};

team.show();`,
  },
  {
    name: "new, and forgetting new",
    code: `function User(nick) {
  this.nick = nick;
}

// every new makes a fresh object for this
const ada = new User("Ada");
const bob = new User("Bob");
console.log(ada.nick, bob.nick);

// without new it is just a plain call
User("Eve");
console.log(window.nick);`,
  },
  {
    name: "Plain calls, sloppy or strict",
    code: `function sloppy() {
  console.log("sloppy:", this === window);
}

function strict() {
  "use strict";
  console.log("strict:", this);
}

class Cart {
  // class code is always strict
  total() {
    console.log("class:", this);
  }
}
const { total } = new Cart();

sloppy();
strict();
total();`,
  },
  {
    name: "Only the last dot counts",
    code: `const house = {
  owner: "Ada",
  room: {
    owner: "Bob",
    who() {
      console.log("owner:", this.owner);
    },
  },
};

house.room.who();`,
  },
];
